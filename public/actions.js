'use strict';
// RPC3f: the actions of the page: merge, re-run, add repos, rooms, the ACTIONS table of click handlers (data-act) and the usage bar. index.html loads this file after board.js and
// BEFORE app.js; they share the global scope (like data.js, feed.js, tabs.js, chat.js, board.js, view.js and resumen.js), so what is used from app.js (S, V, R, $, TOKEN...) is only
// touched when a function is called, never while this file loads. The boot that runs at load (the document listeners, the setIntervals, loadUsage() and the init function) stays
// in app.js, which is only the boot file now (test/rpc3f-actions.test.js loads this file alone).

// ---------- actions ----------
async function doMerge(id, n) {
  const pr = (S.prs[id]?.prs || []).find((x) => x.number === n);
  if (!pr || S.busy[`${id}:${n}`]) return;
  const { method, del } = S.prefs;
  const key = `${id}:${n}`;
  S.busy[key] = true; draw();
  let unsure = null; // P1: the error of a merge that may have happened anyway; the button waits for a fresh list of PRs
  try {
    const r = await api('/api/merge', { id, number: n, method, deleteBranch: del });
    // Merged: S.merged keeps the button disabled until GitHub stops listing the PR, so it never comes back to life early.
    S.merged[key] = Date.now();
    // RP172: a merge from the panel sends /flow-base by itself, only to a session that is open and free (the hold of the delivery buttons, RP159/RP163); otherwise the card keeps its button. It never starts a closed session.
    const go = V && sessionOf(id) === 'idle' && V.deliveryHold({ sending: S.sending[id], session: sessionOf(id), jobs: jobsOfRepo(id) }) === '';
    toast(`#${n} merged${r.branch === 'deleted' ? ' · branch deleted' : r.branch === 'auto' ? ' · branch auto-deleted' : ''}${r.requested ? ` · merged with ${r.method} (${r.requested} is not allowed here)` : ''} · ${go ? 'running /flow-base' : 'run /flow-base when the session is free'}`, 'ok');
    if (go) ACTIONS.pi({ dataset: { id, cmd: 'flow-base' }, disabled: false });
  } catch (e) {
    if (V && V.mergeErrorUnsure(e && e.status)) { unsure = e; S.busy[key] = 'checking'; } else toast(`#${n}: ${e.message}`, 'bad');
  }
  if (!unsure) delete S.busy[key];
  draw();
  try { await refreshRepo(id, { catchUp: true }); } finally {
    if (unsure) {
      delete S.busy[key];
      // Only a list of PRs read now proves the PR is gone: a failed read (often the same outage that lost the answer) proves nothing.
      if (!S.prs[id] || !Array.isArray(S.prs[id].prs)) toast(`#${n}: ${unsure.message} · the pull requests could not be read: check the PR on GitHub before merging again`, 'bad');
      else if (prOfId(id, n)) toast(`#${n}: ${unsure.message} · it is still listed as open`, 'bad');
      else toast(`#${n} is no longer open on GitHub: it was merged or closed (the answer was lost)`, 'ok');
    }
    draw();
  }
}

function persistLive() { try { localStorage.setItem('repo-panel.live', JSON.stringify(S.slive === true)); } catch { /* not persisted */ } } // RP158

// RP137: the tap on ANY Merge button. Under 760 px it opens the sheet that asks first (and only when the button is on: the same rule); from 760 px up, or when the width is not known, it merges as it always did.
function mergeTap(id, n) {
  if (!phoneNow()) return doMerge(id, n);
  const pr = prOfId(id, n);
  if (!pr || !V || V.mergeButton(pr, mergeCtxOf(id, n)).enabled !== true) return;
  S.mergeSheet = { id, n, chatId: S.chat.id || null, head: pr.head, title: pr.title }; // what the person is shown: the confirm refuses a different PR that took the same number
  draw();
}
// The Merge of the sheet. The sheet closes FIRST (a second tap finds nothing), the rule is asked again with the live data, and only then the order goes out, once.
function mergeConfirm() {
  const sh = S.mergeSheet;
  if (!sh) return;
  S.mergeSheet = null;
  const pr = prOfId(sh.id, sh.n);
  if (!pr || !V || (S.chat.id || null) !== sh.chatId || pr.head !== sh.head || pr.title !== sh.title || V.mergeButton(pr, mergeCtxOf(sh.id, sh.n)).enabled !== true) { draw(); toast(`#${sh.n}: not ready to merge any more`, 'bad'); return; }
  doMerge(sh.id, sh.n);
}

async function doRerun(id, n) {
  S.busy[`${id}:${n}`] = true; draw();
  try { const r = await api('/api/rerun', { id, number: n }); toast(`Re-running ${r.rerun} workflow run(s)`, 'ok'); }
  catch (e) { toast(e.message, 'bad'); }
  delete S.busy[`${id}:${n}`];
  setTimeout(() => refreshRepo(id, { catchUp: true }), 2500);
}

async function addRepos(paths) {
  const group = $('#addGroup').value.trim();
  if (!group) { toast('Pick or type a group first', 'bad'); return; }
  let ok = 0;
  for (const path of paths) {
    try { await api('/api/repos', { path, group }); ok++; } catch (e) { toast(`${path}: ${e.message}`, 'bad'); }
  }
  if (!ok) return;
  toast(`${ok} repo(s) added`, 'ok');
  await loadConfig();
  draw();
  refreshAll();
}

// Re-reads the rooms after the server changed them; the board and the Conformity tab follow.
async function reloadRooms() {
  await loadConfig();
  draw();
  loadRooms();
}

async function createRoom() {
  const err = $('#roomError');
  const btn = $('#roomSubmit');
  err.hidden = true;
  btn.disabled = true;
  try {
    await api('/api/rooms/create', { name: $('#roomName').value, path: $('#roomPath').value.trim() });
    $('#roomDialog').close();
    toast('Room added', 'ok');
    await reloadRooms();
  } catch (e) { err.textContent = e.message; err.hidden = false; }
  btn.disabled = false;
}

// The commands whose result is judged from Git: the page reads a fresh baseline of the repo before sending them.
// RP297a: open (or refresh) the dialog with the report of the last automatic period of a repo.
// RP298b: a room's chat opens the joined report of its members (S.apReportRoom names the room; Confirm and Revert carry the member's id).
async function openApReport(id, room = '') {
  if (!R) return;
  S.apReportId = id;
  S.apReportRoom = room;
  const dlg = $('#apReportDialog');
  let r;
  try { r = await api(room ? `/api/room/autopilot/report?room=${encodeURIComponent(room)}` : `/api/autopilot/report?id=${encodeURIComponent(id)}`); } catch (e) { toast(`Autopilot report: ${e.message}`, 'bad'); return; }
  if (S.apReportId !== id || S.apReportRoom !== room) return;
  $('#apReportBody').innerHTML = R.autopilotReportHtml(r, room || nameOf(id), nameOf);
  if (!dlg.open) dlg.showModal();
}

// RP298b: the mode of a whole room (null: Per member). A refusal (409: a member does not meet the requirements) is said as the server wrote it and
// changes nothing; turning it off from on opens the joined report. The members' chips follow on the next read of /api/autopilot.
async function setRoomAutopilot(id, room, mode) {
  S.apBusy[id] = true; draw();
  const before = R ? R.roomAutopilotView(room) : { on: false };
  try {
    const r = await api('/api/room/autopilot', { room: room.name, mode });
    if (r && r.mode === null) delete room.autopilot; else room.autopilot = r ? r.mode : mode;
    if (before.on && (mode === null || mode === 'off')) openApReport(id, room.name);
    toast(`Room autopilot: ${R ? R.roomAutopilotView(room).label : mode}`, 'ok');
    loadAutopilot();
  } catch (e) { toast(`Room autopilot: ${e.message}`, 'bad'); }
  delete S.apBusy[id]; draw();
}

const JUDGED_CMDS = ['flow-ship', 'flow-ship-unstage', 'flow-commit', 'flow-commit-unstage', 'flow-pr', 'flow-base', 'flow-base-stash'];

// RP140: how long the page waits for a compaction (it calls the model): a little more than the server's ten minutes.
const COMPACT_WAIT_MS = 605000;

// RP259: one action to a feed session, one at a time per session; the session's answer (or the refusal) shows as a toast.
async function feedAction(el, kind, args) {
  const key = `${el.dataset.id} ${el.dataset.session}`;
  if (S.feedBusy[key]) return;
  S.feedBusy[key] = true;
  draw();
  try {
    const r = await api('/api/feed/action', { id: el.dataset.id, session: el.dataset.session, kind, args });
    if (r && r.ok) toast(kind === 'abort_turn' ? 'Stopped' : kind === 'send_prompt' ? 'Message delivered' : 'Answer delivered', 'ok');
    else toast(`Not delivered: ${(r && r.error && r.error.message) || 'the session did not take it'}`, 'bad');
  } catch (e) { toast(e.message, 'bad'); } finally {
    delete S.feedBusy[key];
    loadFeed();
    draw();
  }
}

const ACTIONS = {
  'refresh-all': () => refreshAll({ force: true }),
  'fetch-all': async () => { toast('Fetching all repos…'); await Promise.all(allRepos().map((r) => fetchRepo(r.id))); toast('Fetch done', 'ok'); },
  // RP64: the chip opens the single viewer, the Changes tab of the right panel; from the Work tab the page goes to the Summary first.
  'diff': (el) => { const id = el.dataset.id; if (S.tab !== 'summary') setTab('summary'); if (S.chat.id !== id) openChat(id); setChatTab('changes'); },
  // RP90: touching a file of the Changes list opens it in the ONE diff tab of the centre (reused for every file); RP92 will open it from the files card.
  'changes-file': (el) => { const p = el.dataset.path || ''; if (!p) { draw(); return; } S.chat.dfile = p; S.chat.ffile = ''; if (narrowOn()) { loadChanges(); showDetail('diff'); } else setChatTab('diff'); }, // RP130: the viewer tab is ONE, a diff or a file; RP196: under 760 px it is the detail screen of the column
  'diff-split': () => setPref('split', !S.prefs.split), // RP66c: the side-by-side diff on or off, kept with the other preferences
  'md-source': (el) => setPref('mdSource', el.dataset.v === 'source'), // RP269: a Markdown file rendered or as its source, remembered for the next one
  // RP296b: the mode of the autopilot of the open chat's repo; sending a mode again clears a pause.
  'autopilot-set': async (el) => {
    const id = S.chat.id; const mode = el.dataset.mode;
    if (!id || S.apBusy[id]) return;
    const room = apRoomOf(id);
    if (room) { setRoomAutopilot(id, room, mode === '' ? null : mode); return; } // RP298b: in a room's chat the switch is the room's
    S.apBusy[id] = true; draw();
    const wasOn = !!S.autopilot[id] && S.autopilot[id].mode !== undefined && S.autopilot[id].mode !== 'off';
    try { const r = await api('/api/autopilot', { id, mode }); if (wasOn && mode === 'off') openApReport(id); S.autopilot[id] = { ...(r.autopilot || {}), phase: r.phase, unit: r.unit, pr: r.pr, paused: r.paused, parked: r.parked || [] }; toast(`Autopilot: ${R ? R.autopilotView(S.autopilot[id]).label : mode}`, 'ok'); } catch (e) { toast(`Autopilot: ${e.message}`, 'bad'); if (e.status === 409) loadApRequirements(id); } // RP296g: a refused mode re-reads what is missing
    delete S.apBusy[id]; draw();
  },
  'ap-menu': () => { S.chat.apMenu = !S.chat.apMenu; draw(); }, // RP296h: the menu of the autopilot chip of the chat head
  'ch-menu': () => { S.chat.menu = !S.chat.menu; S.chat.menuFocus = S.chat.menu ? 'item' : 'btn'; draw(); }, // RP195: the ⋮ menu of the head of the chat
  'detail-close': () => { S.chat.detail = ''; draw(); }, // RP196: the arrow of the detail screen of the column: back to its list
  'diff-close': () => { S.chat.dfile = ''; S.chat.ffile = ''; if (S.chat.tab === 'diff' || S.chat.tab === 'file') S.chat.tab = 'chat'; draw(); },
  // RP130: with the column in, a file of its explorer opens in the viewer tab of the centre; without it the chat's own Files tab reads it as before.
  'files-open': (el) => { const p = el.dataset.path || ''; if (!p) return; if (columnOn()) { S.chat.ffile = p; S.chat.dfile = ''; if (narrowOn()) showDetail('file'); else setChatTab('file'); } loadFile(p); }, // RP196: under 760 px it is the detail screen of the column
  // The button says what the person SEES (data-open): the default is open only when a changed file is inside, so toggling flips that.
  'files-dir': (el) => { (S.filesOpen[S.chat.id] ||= {})[el.dataset.path || ''] = el.dataset.open !== 'true'; if (columnOn()) S.chat.colFocus = { act: 'files-dir', key: 'path', val: el.dataset.path || '' }; draw(); },
  'tab': (el) => { if (['summary', 'work', 'conformity', 'settings'].includes(el.dataset.tab)) { if (el.dataset.tab === 'conformity') projectRepos().forEach((r) => loadApRequirements(r.id)); setTab(el.dataset.tab); } }, // RP296g: opening Conformity reads the autopilot requirements again
  // RP111b: an option of the PANEL. The key must be one the page knows (it is checked again by the server against its closed list); the new value is the opposite of the one read.
  'setting-toggle': async (el) => {
    const key = el.dataset && el.dataset.key;
    if (typeof key !== 'string' || !Object.hasOwn(S.settings.options, key) || typeof S.settings.options[key] !== 'boolean') return;
    try {
      const d = await api('/api/settings', { key, value: !S.settings.options[key] });
      Object.assign(S.settings, { options: settingsMap(d), saved: 'Saved to config.json', error: '' });
    } catch (e) { Object.assign(S.settings, { saved: '', error: String((e && e.message) || 'Could not save').slice(0, 200) }); }
    draw();
  },
  // An option of THIS BROWSER: the preference that already exists, from a closed list with the type each one has. Nothing goes to the server.
  'pref-set': (el) => {
    const { pref, value } = (el && el.dataset) || {};
    const v = value === 'true' ? true : value === 'false' ? false : value;
    const ok = (pref === 'method' && ['squash', 'merge', 'rebase'].includes(v)) || ([ 'del', 'cleanAsColumn', 'split', ...(N ? N.PREF_KEYS : [])].includes(pref) && typeof v === 'boolean');
    if (!ok) return;
    Object.assign(S.settings, { saved: 'Saved in this browser', error: '' });
    setPref(pref, v);
    syncPrefControls();
  },
  // RP213: under 760 px a repo block of Conformity folds. S.conf.fold keeps only what the person chose (id -> true open / false closed); a repo with no entry follows V.reqFold's rule, so a redraw changes nothing.
  'req-fold': (el) => { const id = el.dataset.id; if (!id) return; const shown = V.reqFold(S.req[id], S.conf.fold.get(id)).open; S.conf.fold.set(id, !shown); drawConformity(); $(`#conformityView [data-act="req-fold"][data-id="${id}"]`)?.focus(); },
  // RP212: under 760 px the chips of a Settings row are folded; the open rows are kept in S.settings.open so a redraw does not close them, and the focus goes back to the control that was used.
  'st-fold': (el) => { const k = el.dataset.key; if (!k) return; const o = S.settings.open; if (o.has(k)) o.delete(k); else o.add(k); drawSettings(); $(`#settingsView [data-act="st-fold"][data-key="${k}"]`)?.focus(); },
  // RP178: the system notification needs a click of the person to ask for the permission; the test button shows what a notice does, whatever the view and the switches say.
  'notify-allow': async () => {
    if (typeof Notification === 'undefined') { toast('This browser has no system notifications', 'bad'); return; }
    try { await Notification.requestPermission(); } catch { /* denied or closed: the settings show the state */ }
    drawSettings();
  },
  'notify-test': () => { if (N) applyNotice({ id: '0000000000', kind: 'deliver', title: 'Test', body: 'This is how a notice looks and sounds' }, true); },
  // RP179: Web Push of this device. The permission is asked first, straight from the click (iOS refuses it otherwise).
  'push-enable': async () => {
    try {
      if (await Notification.requestPermission() !== 'granted') { drawSettings(); return; }
      const reg = await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
      const { key } = await api('/api/push/key');
      const applicationServerKey = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey });
      await api('/api/push/subscribe', sub.toJSON());
      S.pushSub = true;
    } catch (e) { toast(`Push not enabled: ${String((e && e.message) || e).slice(0, 120)}`, 'bad'); }
    drawSettings();
  },
  'push-disable': async () => {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/sw.js');
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) { await api('/api/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      S.pushSub = false;
    } catch (e) { toast(`Push not disabled: ${String((e && e.message) || e).slice(0, 120)}`, 'bad'); }
    drawSettings();
  },
  'push-test': async () => {
    try { const d = await api('/api/push/test', {}); toast(d.sent ? 'Test push sent' : 'The push service did not take it', d.sent ? 'ok' : 'bad'); } catch (e) { toast(`Test failed: ${String((e && e.message) || e).slice(0, 120)}`, 'bad'); }
  },
  // RP121: the header of the repos column. Search and menu are page-only state (S.lh); Clear filters (in the ⋮ menu) undoes the shared filters.
  'lh-search-open': () => { S.lh.search = true; S.lh.menu = false; S.lh.focus = true; draw(); }, // RP189: reached from the ⋮ menu (or the key /), which it closes
  'lh-search-close': () => { S.lh.search = false; draw(); },
  'lh-filters': () => { S.lh.menu = !S.lh.menu; draw(); },
  'lh-menu-close': () => { S.lh.menu = false; S.lh.focusBtn = true; draw(); }, // the close button of the filter menu: only closes it (the filters stay) and gives the focus back to the funnel
  'lh-clear': () => { S.q = ''; S.group = ''; S.scope = { kind: 'all' }; S.sfilter = 'all'; S.slive = false; persistLive(); draw(); },
  // RP158: the filter «Working now»: the button says the value it sets (on or off, anything else is off) and the page remembers it.
  'slive': (el) => { S.slive = !!el && !!el.dataset && el.dataset.live === 'on'; persistLive(); draw(); },
  'sfilter': (el) => { S.sfilter = el.dataset.filter === 'attention' ? 'attention' : 'all'; draw(); },
  'toggle-group': (el) => { S.collapsed[el.dataset.group] = !S.collapsed[el.dataset.group]; draw(); },
  'scope': (el) => { S.scope = el.dataset.kind === 'room' ? { kind: 'room', name: el.dataset.name } : { kind: el.dataset.kind === 'none' ? 'none' : 'all' }; draw(); },
  'chat-open': (el) => openChat(el.dataset.id),
  // RP91: with the column in, setChatTab turns the Tasks tab into the Chat one (the tasks card is already there); without it the chat opens on its Tasks tab as before.
  'tasks-open': (el) => { openChat(el.dataset.id, 'tasks'); if (S.chat.id === el.dataset.id) { if (columnOn()) S.chat.colTab = 'tasks'; setChatTab('tasks'); if (narrowOn()) setZone('repo'); } }, // RP128: with the column in, the tasks are ITS tab
  'chat-tab': (el) => setChatTab(el.dataset.tab),
  'notes-retry': () => flushNotes(),
  'notes-disk': () => { const p = S.pad[S.chat.id]; if (p && p.status === 'conflict' && p.disk) { Object.assign(p, { text: p.disk.text, savedText: p.disk.text, base: p.disk.rev, status: 'saved', error: '', gen: p.gen + 1 }); p.req++; draw(); } },
  'notes-mine': () => { const p = S.pad[S.chat.id]; if (p && p.status === 'conflict' && p.disk) { p.base = p.disk.rev; p.status = 'saving'; saveNotes(S.chat.id); draw(); } },
  'tasks-done': () => { S.tasksOpenDone = !S.tasksOpenDone; draw(); },
  // RP128: the right column. The tab and the folded folders belong to the opening (S.chat is replaced when another repo opens); a tab that does not exist reads as Changes.
  'col-tab': (el) => { const t = el && el.dataset && (['tasks', 'status', 'files'].includes(el.dataset.tab) || (el.dataset.tab === 'members' && !!roomByFolder(S.chat.id)) || (el.dataset.tab === 'notes' && narrowOn())) ? el.dataset.tab : 'changes'; if (S.chat.colTab === 'notes' && t !== 'notes') flushNotes(); S.chat.colTab = t; S.chat.colFocus = { id: `coltab-${t}` }; if (t === 'files') loadFiles(); if (t === 'tasks') loadTasks({ force: true }); if (t === 'notes') loadNotes(); draw(); },
  'col-folder': (el) => {
    const p = el && el.dataset && el.dataset.path;
    const facts = S.local[S.chat.id];
    if (typeof p !== 'string' || !p || !facts || !R.treeFolderPaths(facts.files).includes(p)) return; // only a folder of the tree on screen
    const fold = Object.assign(Object.create(null), S.chat.colFold);
    if (fold[p]) delete fold[p]; else fold[p] = true;
    S.chat.colFold = fold;
    S.chat.colFocus = { act: 'col-folder', key: 'path', val: p };
    draw();
  },
  // RP149: "+N more" of Pending opens and closes in place; the refresh button fetches the repo and then reads the list again (a failed fetch still reads what is on this machine and says so).
  'tasks-more': () => { S.tasksMore = !S.tasksMore; S.chat.colFocus = { act: 'tasks-more', key: 'k', val: 'more' }; draw(); },
  'tasks-refresh': async () => {
    const chat = S.chat;
    const { id } = chat;
    if (!id || chat.tasksRefreshing) return;
    chat.tasksRefreshing = true;
    chat.tasksRefreshFailed = false;
    draw();
    try { await api('/api/fetch', { id }); } catch { chat.tasksRefreshFailed = true; }
    if (S.chat === chat) await loadTasks({ force: true });
    chat.tasksRefreshing = false;
    if (S.chat === chat) draw();
  },
  'zone-back': () => zoneBack(), // RP157: the arrow of the Repo screen
  'chat-back': () => chatBack(), // RP134: the arrow of the chat head, under 760 px
  'zone-set': (el) => setZone(el && el.dataset && el.dataset.zone), // RP133: the zone of the open repo (chat or repo); the buttons that use it come with RP134
  'tasks-fold': (el) => {
    const k = el && el.dataset && el.dataset.fold;
    if (k !== 'done') return; // RP149: Pending and Blocked are open lists now; only Completed folds
    S.tasksFold = { ...S.tasksFold, [k]: !S.tasksFold[k] };
    S.chat.colFocus = { act: 'tasks-fold', key: 'fold', val: k };
    draw();
  },
  'chat-close': () => closeChat(),
  'chat-send': () => sendChatMessage(),
  'chat-attach': () => { const f = $('#msgFile'); if (f && S.chat.id) f.click(); }, // RP215b: the picker (on an iPhone it offers the photo library and the camera)
  'attach-remove': (el) => removeAttached(S.chat.id, Number(el.dataset.n)),
  'chat-steer': () => sendChatMessage('steer'), // RP236
  // RP245b: Stop of the running shell command of the open chat (pi's abort_bash); its answer then closes the bubble as cancelled.
  'shell-stop': async () => {
    const id = S.chat.id;
    if (!id) return;
    try { await api('/api/rpc/abort-bash', { id }); } catch (e) { toast(e.message, 'bad'); }
  },
  // RP245b: folds or unfolds the output of the last shell command of the open chat.
  // RP252: a run of the history (data-shell, the id of its entry) keeps its fold in S.shellOpen, so a new read of the history does not close it.
  'shell-toggle': (el) => {
    const key = el && el.dataset ? el.dataset.shell : '';
    if (key && S.chat.id) {
      const open = S.shellOpen[S.chat.id] || [];
      S.shellOpen[S.chat.id] = open.includes(key) ? open.filter((k) => k !== key) : [...open, key].slice(-50);
      draw();
      return;
    }
    const r = S.chat.id && S.rpc[S.chat.id];
    if (r && r.bash) r.bash = { ...r.bash, open: r.bash.open !== true };
    draw();
  },
  'chat-queue': () => sendChatMessage('followUp'), // RP236
  // RP289: opens or closes one queued message (all its text, or 3 lines).
  'chat-qmore': (el) => { const id = S.chat.id, k = el.dataset.key; if (!id || !k) return; const o = S.qOpen[id] || (S.qOpen[id] = new Set()); if (o.has(k)) o.delete(k); else o.add(k); draw(); },
  // RP236: takes the queued messages back from pi and puts their texts in the box (corrections first, in their order), so nothing written is lost.
  'chat-unqueue': async () => {
    const id = S.chat.id;
    if (!id) return;
    try {
      const q = await api('/api/rpc/clear-queue', { id });
      const texts = [...((q && q.steering) || []), ...((q && q.followUp) || [])].filter((t) => typeof t === 'string' && t);
      if (S.rpc[id]) S.rpc[id].queue = { steering: [], followUp: [] };
      if (texts.length) putBack(id, texts.join('\n'));
    } catch (e) { toast(e.message, 'bad'); }
    draw();
  },
  'msg-expand': () => setMsgComposing(!S.composing, true), // RP208: expand the message box over the list, or fold it back
  // RP166: a quick-reply button sends the option held in S.quick (the index is a digit, the text is never read from the element) through the message box path. It only acts while the message it was drawn for is still the
  // last one and the conditions still hold (a fresh read gives the same signature): a double click finds the pending message and does nothing.
  'quick-reply': (el) => {
    const q = S.quick;
    const raw = el && el.dataset ? el.dataset.i : undefined;
    const i = typeof raw === 'string' && /^[0-9]$/.test(raw) ? Number(raw) : -1;
    const now = R && S.chat.id ? R.quickOf(chatView()) : null;
    if (!q || !now || q.id !== S.chat.id || q.sig !== now.sig || i < 0 || i >= q.options.length) return;
    sendChatText(q.options[i]);
  },
  // RP166: the Reply button only moves the cursor to the message box; it sends nothing.
  'quick-focus': () => { const box = $('#msgBox'); if (box) { box.focus(); if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' }); } },
  // RP106b: the start of the text of one tool result, on request. The chip names the call; a second click folds it. An answer that arrives after the chat changed is dropped (the bag is replaced when a chat opens or closes).
  'chat-result': async (el) => {
    const { call } = el.dataset;
    const id = S.chat.id;
    if (!id || !call || !/^[A-Za-z0-9_.:-]{1,80}$/.test(call)) return;
    const bag = S.chatResults;
    const cur = Object.hasOwn(bag, call) ? bag[call] : null;
    if (cur && cur.state === 'loading') return;
    if (cur && cur.state === 'ok') { delete bag[call]; draw(); return; }
    bag[call] = { state: 'loading' };
    draw();
    try {
      const r = await api(`/api/chat/result?id=${encodeURIComponent(id)}&call=${encodeURIComponent(call)}`);
      if (S.chatResults !== bag) return;
      bag[call] = { state: 'ok', text: typeof r.text === 'string' ? r.text.slice(0, 2000) : '' };
    } catch (e) {
      if (S.chatResults !== bag) return;
      bag[call] = { state: 'error', error: String((e && e.message) || 'Result unavailable').slice(0, 200) };
    }
    draw();
  },
  // RP236b (S3): pi goes on with the queued messages after an abort, so the queue is taken back first (as pi's docs advise) and its texts return to the box. A Clear queue that fails
  // never keeps Stop from stopping.
  'chat-stop': async () => {
    const id = S.chat.id;
    if (!id) return;
    try {
      const q = await api('/api/rpc/clear-queue', { id });
      const texts = [...((q && q.steering) || []), ...((q && q.followUp) || [])].filter((t) => typeof t === 'string' && t);
      if (S.rpc[id]) S.rpc[id].queue = { steering: [], followUp: [] };
      if (texts.length) putBack(id, texts.join('\n'));
    } catch { /* the run is stopped anyway */ }
    try { await api('/api/rpc/abort', { id }); } catch (e) { toast(e.message, 'bad'); }
    draw();
  },
  // RPC2-3: answer a dialog pi is waiting for. The answer is built HERE from the dialog the page holds (S.rpc), never from the text of the button: the
  // click names the request and the kind, the option is the one at that index and the typed text is read from the card's own field. Posted ONCE: the
  // card locks at the click and only a refusal unlocks it; a 409 (the question is gone) resyncs the status, which takes the card away.
  'rpc-answer': async (el) => {
    const { id, request, kind } = el.dataset;
    const ask = id && S.rpc[id] && (S.rpc[id].asks || []).find((d) => d.requestId === request);
    if (!R || !ask || S.askBusy[request]) return;
    let answer = null;
    if (kind === 'cancel') answer = { cancelled: true };
    else if (kind === 'deny' && ask.method === 'confirm') answer = { confirmed: false };
    // RP245: a cut or hidden text no longer blocks the answer (parity with the terminal); the card says so. The option is still the one at that index of the dialog held here.
    else if (kind === 'allow' && ask.method === 'confirm') answer = { confirmed: true };
    else if (kind === 'option' && ask.method === 'select' && typeof ask.options[Number(el.dataset.index)] === 'string' && !R.optionCut(ask, ask.options[Number(el.dataset.index)])) answer = { value: ask.options[Number(el.dataset.index)] };
    else if (kind === 'send' && (ask.method === 'input' || ask.method === 'editor')) {
      const box = typeof el.closest === 'function' ? el.closest('.ch-ask') : null;
      const field = box && box.querySelector('.ask-field');
      if (field && typeof field.value === 'string') answer = { value: field.value };
    }
    if (!answer) return;
    S.askBusy[request] = true;
    draw();
    try {
      await api('/api/rpc/dialog', { id, requestId: request, ...answer });
      await rpcSync(id);
      delete S.askBusy[request];
    } catch (e) {
      delete S.askBusy[request];
      if (e.status === 409) await rpcSync(id); else toast(e.message, 'bad');
    }
    draw();
  },
  'chat-adopt': async (el) => {
    const { id, session } = el.dataset;
    if (S.chat.starting) return; // RP99: a new session is starting: the server would refuse (409) and the list is disabled
    // RP100: pi does not lock its session files; a session written to a moment ago may be open in a terminal, and two programs on the same session mix up its history.
    if (el.dataset.recent === '1' && !confirm('This session was written to a moment ago, so it may be open in a terminal. Two programs on the same session mix up its history. Open it here anyway?')) return;
    if (S.chat.terminal) { S.chat.terminal = null; draw(); } // RP118: another session is adopted: the line of the old one must not stay (repainted here: loadChat only redraws when what it read changed)
    try { await api('/api/sessions/adopt', { id, session }); } catch (e) { toast(e.message, 'bad'); }
    if (S.chat.id === id) loadChat(id);
  },
  'chat-start': async (el) => {
    const { id } = el.dataset;
    if (S.chat.starting) return;
    S.chat.starting = true;
    S.chat.terminal = null; // RP118: a NEW session has its own id
    el.disabled = true;
    setRpc(id, { state: 'starting', error: '' }); // RP99: the composer waits and the list is disabled until it answers
    draw();
    try { S.rpc[id] = V.rpcFromStatus(S.rpc[id], await api('/api/rpc/start', { id, new: true }, { timeoutMs: START_WAIT_MS })); } catch (e) { setRpc(id, { state: 'closed' }); toast(startError(e).message, 'bad'); } // RP99: a NEW session with its own id
    S.chat.starting = false;
    el.disabled = false;
    if (S.chat.id === id) loadChat(id);
    draw();
  },
  // RP118: shows (or hides) the line to open the session of the open chat in a normal terminal. The line is read when the button is clicked, never when a chat opens; the server writes it. An answer that
  // arrives after another chat was opened, or after the block was hidden, is dropped; a failure says one fixed thing and never the raw error.
  'session-terminal': async () => {
    const id = S.chat.id;
    if (!id) return;
    if (S.chat.terminal) { S.chat.terminal = null; draw(); return; }
    const seq = S.chat.seq;
    const mine = { open: true, loading: true };
    S.chat.terminal = mine;
    draw();
    let next;
    try {
      const r = await api(`/api/terminal?id=${encodeURIComponent(id)}`);
      next = r && r.available === true && typeof r.command === 'string' ? { open: true, available: true, cwd: r.cwd, command: r.command, sessionId: r.sessionId, shell: r.shell } : { open: true, available: false, reason: r && typeof r.reason === 'string' ? r.reason : '' };
    } catch (e) { next = { open: true, failed: true }; }
    if (S.chat.id !== id || S.chat.seq !== seq || S.chat.terminal !== mine) return;
    S.chat.terminal = next;
    draw();
  },
  // Copies the command kept in the page state (never text read back from the screen).
  'terminal-copy': async () => {
    const t = S.chat.terminal;
    if (!t || typeof t.command !== 'string') return;
    try { await navigator.clipboard.writeText(t.command); } catch (e) { toast('Could not copy: select the command and copy it by hand', 'bad'); return; }
    if (S.chat.terminal === t) { t.copied = true; draw(); }
  },
  'terminal-hide': () => { S.chat.terminal = null; draw(); },
  // RP98: stops the session of the open chat and releases its adoption, so the chat comes back to the list of sessions. A session that is working or asking is confirmed first (closing stops what it is doing).
  'session-new': () => renewSession(S.chat.id), // RP264
  'session-close': async () => {
    const id = S.chat.id;
    if (!id || S.chat.closing) return;
    const st = S.rpc[id] && S.rpc[id].state;
    if ((st === 'busy' || st === 'asking') && !confirm('This session is working. Close it anyway? What it is doing is stopped.')) return;
    S.chat.terminal = null; // RP118: the line of a session that is going away is never shown again
    S.chat.closing = true;
    draw();
    try {
      await api('/api/rpc/close', { id });
      S.rpc[id] = V.rpcFromStatus(S.rpc[id], { state: 'closed', pendingDialogs: [], sessionId: null });
    } catch (e) { toast(e.message, 'bad'); }
    S.chat.closing = false;
    if (S.chat.id === id) loadChat(id);
    draw();
  },
  // RP140 (S28): compacts the context of the open chat's session by hand. An answer in progress is stopped by compacting, so a busy session is confirmed first and only then sent with force; the server decides anyway.
  // The mark goes on at the click (no second send, `Compacting…`); the verdict of the server comes back as a fixed message, and the status gives the true mark back. A success reads the history again (the
  // `Context compacted` marker); the context is read by the end event of the session (RP139), not here.
  'compact': async () => {
    const id = S.chat.id;
    const cur = id && S.rpc[id];
    if (!cur || cur.compacting || (cur.state !== 'idle' && cur.state !== 'busy')) return;
    const busy = cur.state === 'busy';
    if (busy && !confirm('The session is answering. Compacting stops that answer first. Compact anyway?')) return;
    delete S.notes[id];
    setRpc(id, { compacting: true, error: '' });
    draw();
    try {
      await api('/api/rpc/compact', busy ? { id, force: true } : { id }, { timeoutMs: COMPACT_WAIT_MS });
      setRpc(id, { compacting: false });
      if (S.chat.id === id) loadChat(id);
    } catch (e) {
      sayNote(id, e.message);
      await rpcSync(id);
    }
    draw();
  },
  'pi': async (el) => {
    const { id, cmd, pr } = el.dataset;
    if (S.sending[id]) return; // a second click while the first order is on its way never sends another
    S.sending[id] = cmd;
    el.disabled = true;
    draw();
    try {
      if (rpcNeedsStart(id)) await ensureRpcStarted(id);
      // The baseline of the verdict is read fresh, right before sending, so a stale card cannot fake "HEAD changed".
      const judged = JUDGED_CMDS.includes(cmd);
      const before = judged ? await api(`/api/local?id=${id}`).catch(() => null) : null;
      const d = await api('/api/pi', pr ? { id, command: cmd, pr: Number(pr) } : { id, command: cmd });
      if (judged && before && !before.error && d.sent && d.disposition !== 'handled') { // RP233: a prompt pi handled started no run: there is nothing to judge
        setFact('local', id, before);
        startSent(id, { cmd, at: Date.now(), head: before.head ?? null, branch: before.branch ?? null, files: before.files.length, ahead: before.ahead || 0 });
      } else if (!judged && d.sent && d.disposition !== 'handled') startSent(id, { cmd, at: Date.now() });
      const what = cmd === 'fix-pr' ? `the fix order for #${pr}` : cmd === 'flow-base-stash' ? '/flow-base --stash' : cmd === 'flow-ship-unstage' ? '/flow-ship --unstage' : `/${cmd}`;
      const note = V.sentToast(what, d);
      toast(note.text, note.tone);
    } catch (e) { toast(e.message, 'bad'); } finally {
      delete S.sending[id];
      el.disabled = false;
      draw();
    }
  },
  'room-dialog': () => {
    S.menu = null;
    draw();
    $('#roomForm').reset();
    $('#roomError').hidden = true;
    $('#roomDialog').showModal();
    $('#roomName').focus();
  },
  'close-room-dialog': () => $('#roomDialog').close(),
  'assign-room': async (el) => {
    S.menu = null;
    draw();
    try {
      await api('/api/rooms/assign', { id: el.dataset.id, room: el.dataset.room || null });
      await reloadRooms();
    } catch (e) { toast(e.message, 'bad'); }
  },
  'remove-room': async (el) => {
    const name = el.dataset.name;
    if (!confirm(`Remove the room "${name}" from the panel?\nThis only removes its registration: the room folder and the repos are not touched, and its members become unassigned.`)) return;
    try {
      await api('/api/rooms/remove', { name });
      await reloadRooms();
    } catch (e) { toast(e.message, 'bad'); }
  },
  // Page session only (never persisted): lifts the declared-state gating of the /flow-ship button for this repo.
  'show-commit': (el) => { S.menu = null; S.showCommit.add(el.dataset.id); draw(); },
  'dismiss-sent': (el) => { clearSent(el.dataset.id); draw(); },
  // RP259: a message, an answer or Stop to a Gentle Shell session the panel does not host; the server checks it all again before writing.
  'feed-send': (el) => {
    const text = prompt('Message to this session:');
    if (text && text.trim()) feedAction(el, 'send_prompt', { text });
  },
  'feed-answer': (el) => feedAction(el, 'answer_question', { via: 'session', toolCallId: el.dataset.call, option: Number(el.dataset.option) }),
  'feed-stop': (el) => { if (confirm('Stop what this session is doing?')) feedAction(el, 'abort_turn', {}); },
  'toggle-menu': (el) => { S.menu = S.menu === el.dataset.menu ? null : el.dataset.menu; draw(); },
  'hide-warning': (el) => setDismissed(el.dataset.id, true),
  'toggle-warning': (el) => { S.menu = null; return setDismissed(el.dataset.id, !S.dismissed.has(el.dataset.id)); },
  // The server builds the order from the repo's requirements; `confirmed` only means the prompt left idle.
  'put-in-conditions': async (el) => {
    const id = el.dataset.id;
    S.menu = null;
    if (S.sending[id]) { draw(); return; } // a second click while an order of this repo is on its way never sends another
    S.sending[id] = 'put-in-conditions'; // the repo behaves as if the command were running from the click until the answer
    draw();
    try {
      if (rpcNeedsStart(id)) await ensureRpcStarted(id);
      const autopilot = el.dataset.scope === 'autopilot'; // RP296g: the Autopilot group asks only for the autopilot requirements the agent can apply
      const d = await api('/api/pi', { id, command: 'put-in-conditions', ...(autopilot ? { scope: 'autopilot' } : {}) });
      if (d.sent) startSent(id, { cmd: 'put-in-conditions', at: Date.now() });
      const note = V.sentToast('the put-in-conditions order', d);
      toast(note.text, note.tone);
    } catch (e) { toast(e.message, 'bad'); } finally {
      delete S.sending[id];
      draw();
    }
  },
  'merge': (el) => mergeTap(el.dataset.id, Number(el.dataset.n)), // RP137: under 760 px it asks first
  'merge-confirm': () => mergeConfirm(),
  'merge-cancel': () => { if (S.mergeSheet) { S.mergeSheet = null; draw(); } },
  'queue-pick': (el) => {
    if (el.dataset.close) setTab(S.backTab);
    S.q = el.dataset.name; $('#search').value = S.q; draw();
  },
  'toggle-problems': () => { S.onlyProblems = !S.onlyProblems; draw(); },
  'snooze': (el) => setSnooze(el.dataset.id, Number(el.dataset.n), true),
  'unsnooze': (el) => setSnooze(el.dataset.id, Number(el.dataset.n), false),
  'toggle-idle': () => setPref('idleOpen', !S.prefs.idleOpen),
  'clean-as-column': () => { $('#cleanAsColumn').checked = true; setPref('cleanAsColumn', true); },
  'toggle-snoozed': (el) => { S.snoozedOpen[el.dataset.col] = !S.snoozedOpen[el.dataset.col]; draw(); },
  'toggle-roadmap': (el) => { S.rmOpen[el.dataset.id] = !S.rmOpen[el.dataset.id]; draw(); },
  'rerun': (el) => doRerun(el.dataset.id, Number(el.dataset.n)),
  'remove': async (el) => {
    const id = el.dataset.id;
    if (!confirm(`Remove "${nameOf(id)}" from the panel?\n(Nothing is deleted from disk or GitHub.)`)) return;
    await api('/api/repos/remove', { id }).catch((e) => toast(e.message, 'bad'));
    await loadConfig(); draw();
  },
  'add-dialog': () => { $('#scanResults').innerHTML = ''; $('#addSelected').hidden = true; $('#addDialog').showModal(); },
  'close-dialog': () => $('#addDialog').close(),
  // RP297a: the report of the autopilot of the open chat's repo, and «Confirm» of one provisional decision (only marks it as seen).
  'autopilot-report': () => { if (S.chat.id) { const room = apRoomOf(S.chat.id); openApReport(S.chat.id, room ? room.name : ''); } },
  'close-ap-report': () => $('#apReportDialog').close(),
  'autopilot-seen': async (el) => {
    const id = el.dataset.id || S.apReportId; const requestId = el.dataset.request; // RP298b: a line of a room's report names its member
    if (!id || !requestId) return;
    el.disabled = true;
    try { await api('/api/autopilot/seen', { id, requestId }); } catch (e) { toast(`Confirm: ${e.message}`, 'bad'); }
    openApReport(S.apReportId, S.apReportRoom);
  },
  // RP297b: «Revert to …» of one provisional decision; the server sends the correction to the session, or only logs it if the task was delivered.
  'autopilot-revert': async (el) => {
    const id = el.dataset.id || S.apReportId; const requestId = el.dataset.request; const option = el.dataset.option;
    if (!id || !requestId || typeof option !== 'string') return;
    el.disabled = true;
    try {
      const r = await api('/api/autopilot/revert', { id, requestId, option });
      toast(r && r.delivered ? 'Reverted in the report: the task was already delivered, nothing was sent' : 'Correction sent to the session', r && r.delivered ? '' : 'ok');
    } catch (e) { toast(`Revert: ${e.message}`, 'bad'); }
    openApReport(S.apReportId, S.apReportRoom);
  },
  'add-one': async () => { const p = $('#addPath').value.trim(); if (p) { await addRepos([p]); $('#addPath').value = ''; } },
  'scan': async () => {
    const dir = $('#addPath').value.trim();
    try {
      S.scan = (await api(`/api/scan?dir=${encodeURIComponent(dir)}`)).repos;
      $('#scanResults').innerHTML = S.scan.length ? S.scan.map((s, i) => `<label class="${s.added ? 'done' : ''}">
        <input type="checkbox" data-scan="${i}" ${s.added ? 'disabled' : 'checked'}> ${esc(s.path)} ${s.added ? '(already added)' : ''}</label>`).join('') : '<div class="done">No git repositories found.</div>';
      $('#addSelected').hidden = !S.scan.some((s) => !s.added);
    } catch (e) { toast(e.message, 'bad'); }
  },
  'add-selected': async () => {
    const picked = [...document.querySelectorAll('[data-scan]:checked')].map((c) => S.scan[Number(c.dataset.scan)].path);
    if (picked.length) { await addRepos(picked); $('#addDialog').close(); }
  },
};

// RP62 (S61, S77): the Claude usage bar. A request that fails, or an answer without a boolean `available` (api() turns a broken body into
// { error }), changes nothing: the last painted value stays, with no toast; before the first good answer the bar stays hidden.
// RP296b: the autopilot of every repo; a failed read keeps what was known.
async function loadAutopilot() {
  let a;
  try { a = await api('/api/autopilot'); } catch { return; }
  if (!a || !a.repos || typeof a.repos !== 'object') return;
  const before = JSON.stringify(S.autopilot);
  S.autopilot = a.repos;
  if (JSON.stringify(S.autopilot) !== before) draw();
}
async function loadUsage() {
  let u;
  try { u = await api('/api/usage'); } catch { return; }
  if (!V || !u || typeof u.available !== 'boolean') return;
  const view = V.usageView(u, { now: Date.now() });
  const el = $('#usage');
  paint(el, V.usageHtml(view)); // RP96: meters and popover; a plain message when there is no data
  el.title = view.state === 'none' ? view.title : ''; // the popover replaces the tooltip
  el.hidden = false;
}
