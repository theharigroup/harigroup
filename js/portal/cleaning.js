/* Lab cleaning rota portal. Talks to Supabase; every rule is enforced by the database (_docs/cleaning-setup.sql).
   The page only shows things and asks for them: places are drawn AUTOMATICALLY and RANDOMLY by the system, nobody can assign them.
   Times are Indian Standard Time. Deadline: 12:00 noon on the cleaning day. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const CFG = window.BOOKING_CONFIG || {};
  const DAYFULL = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  const LABS = ['E222', 'E224'];
  const MIN = 60000, DAY = 86400000, IST = 330 * MIN;
  const UNDO_MS = 30 * MIN;

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const pad = n => String(n).padStart(2, '0');
  const initials = n => (String(n || '?').trim().split(/\s+/).map(w => w[0]).join('').slice(0, 3) || '?').toUpperCase();

  // ---------- time helpers (IST) ----------
  const istDate = ms => new Date(ms + IST);
  const dateStr = ms => { const d = istDate(ms); return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()); };
  const dayMs = ds => Date.parse(ds + 'T00:00:00Z');                   // a calendar day as a UTC instant (for date arithmetic only)
  const addDays = (ds, n) => new Date(dayMs(ds) + n * DAY).toISOString().slice(0, 10);
  const daysBetween = (a, b) => Math.round((dayMs(b) - dayMs(a)) / DAY);
  const dowOf = ds => new Date(dayMs(ds)).getUTCDay();
  const DAYN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const dmy = ds => ds.slice(8, 10) + '-' + ds.slice(5, 7) + '-' + ds.slice(0, 4);
  const dmyd = ds => dmy(ds) + ' (' + DAYN[dowOf(ds)] + ')';
  const fmtDay = ds => new Date(dayMs(ds)).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const fmtLong = ds => new Date(dayMs(ds)).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const fmtTime = iso => { const d = istDate(Date.parse(iso)); const h = d.getUTCHours(), m = d.getUTCMinutes(); return ((h + 11) % 12 + 1) + ':' + pad(m) + ' ' + (h >= 12 ? 'PM' : 'AM'); };
  const todayIST = () => dateStr(Date.now());
  const deadlineMs = ds => Date.parse(ds + 'T12:00:00+05:30');

  // ---------- state ----------
  let client = null, session = null, me = null;
  let settings = { clean_dow: 6, group_email: '' }, holidays = [], places = [], members = [];
  let asg = [], myHist = [], dates = [], dIdx = -1;
  let moves = [], curLab = '', view = 'out', pane = 'plc', editingPlace = null, editingMember = null, pAct = true;

  function say(id, text, kind) { const el = $(id); if (!el) return; el.className = 'bk-msg' + (text ? ' ' + (kind || 'err') : ''); el.textContent = text || ''; }
  const errText = e => (e && e.message) ? e.message : 'Something went wrong. Please try again.';

  // ---------- boot ----------
  if (!CFG.url || !CFG.anonKey || !window.supabase) {
    $('cfg-warn').hidden = false;
    if (CFG.url && CFG.anonKey && !window.supabase) $('cfg-warn').innerHTML = '<b>The sign-in service could not be loaded.</b><br>Check your internet connection and reload the page.';
    return;
  }
  const QS = new URLSearchParams(location.search);
  const LINK = QS.get('token_hash') && /^(invite|recovery|signup|magiclink|email)$/.test(QS.get('type') || '') ? { token_hash: QS.get('token_hash'), type: QS.get('type') } : null;
  if (LINK) history.replaceState(null, '', location.pathname);
  const FIRST_TIME = !!LINK || /type=(signup|invite|recovery)/.test(location.hash);
  let pwPending = FIRST_TIME;
  client = window.supabase.createClient(CFG.url, CFG.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });

  client.auth.onAuthStateChange((event, s) => {
    session = s;
    if (event === 'PASSWORD_RECOVERY') { pwPending = true; showOut('newpw'); return; }
    if (event === 'SIGNED_OUT') { me = null; showOut('login'); return; }
    if (event === 'SIGNED_IN' && view === 'out' && !$('f-newpw').hidden) return;
    if (event === 'SIGNED_IN' && me && s && String(s.user.email || '').toLowerCase() === me.email) return;
    if (pwPending && s) {
      if ($('f-newpw').hidden || view !== 'out') { showOut('newpw'); say('msg', 'Email confirmed. Please choose your password to finish.', 'ok'); }
      return;
    }
    if (event === 'SIGNED_IN' || event === 'INITIAL_SESSION') setTimeout(enter, 0);
  });

  // ---------- sign in / out ----------
  function showOut(mode) {
    if (typeof lucide !== 'undefined') lucide.createIcons();
    view = 'out'; if (window.HariIdle) HariIdle.stop();
    ['v-in', 'v-adm'].forEach(x => { $(x).hidden = true; });
    $('v-out').hidden = false; $('acts').hidden = true;
    ['login', 'forgot', 'newpw', 'confirm'].forEach(m => { $('f-' + m).hidden = m !== mode; });
    $('lt').textContent = { login: 'Welcome back', forgot: 'Forgot Password', newpw: 'Set New Password', confirm: 'Set Your Password' }[mode];
    $('ls').textContent = { login: 'Sign in with your lab credentials to continue.', forgot: 'We will email you a link to choose a new password', newpw: 'Choose a new password for your account', confirm: 'Press Continue to choose your password' }[mode];
    say('msg', '');
  }
  document.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => showOut(b.dataset.mode)));

  $('f-login').addEventListener('submit', async e => {
    e.preventDefault(); say('msg', ''); const btn = $('l-btn'); btn.disabled = true;
    const { error } = await client.auth.signInWithPassword({ email: $('l-email').value.trim().toLowerCase(), password: $('l-pass').value });
    btn.disabled = false; $('l-pass').value = '';
    if (error) say('msg', 'Invalid email or password.');
  });
  $('f-forgot').addEventListener('submit', async e => {
    e.preventDefault(); const btn = $('f-btn'); btn.disabled = true;
    await client.auth.resetPasswordForEmail($('f-email').value.trim().toLowerCase(), { redirectTo: location.origin + '/cleaning.html' });
    btn.disabled = false;
    say('msg', 'If that email has an account, a reset link is on its way.', 'ok');
  });
  $('f-confirm').addEventListener('submit', async e => {
    e.preventDefault(); const btn = $('c-btn'); btn.disabled = true; say('msg', '');
    const { error } = await client.auth.verifyOtp({ token_hash: LINK.token_hash, type: LINK.type });
    btn.disabled = false;
    if (error) { pwPending = false; showOut('login'); return say('msg', 'This link has expired or was already used. Use "Forgot password" below to get a new one.'); }
    pwPending = true; showOut('newpw');
  });
  $('f-newpw').addEventListener('submit', async e => {
    e.preventDefault(); const p = $('n-pass').value;
    if (p.length < 12) return say('msg', 'Use at least 12 characters for your password.');
    if (p !== $('n-pass2').value) return say('msg', 'The two passwords do not match.');
    const { error } = await client.auth.updateUser({ password: p });
    if (error) return say('msg', errText(error));
    $('n-pass').value = ''; $('n-pass2').value = '';
    history.replaceState(null, '', location.pathname);
    pwPending = false;
    say('msg', 'Password saved.', 'ok'); setTimeout(enter, 600);
  });
  async function signOut(msg) { await client.auth.signOut(); me = null; showOut('login'); if (msg) say('msg', msg, 'ok'); }
  function startIdle() { if (window.HariIdle) HariIdle.start(() => signOut('You were signed out after 15 minutes of inactivity.')); }

  // ---------- after sign-in ----------
  async function enter() {
    if (pwPending) return;
    const { data } = await client.auth.getSession(); session = data.session;
    if (!session) { if (view !== 'out') showOut('login'); return; }
    const email = String(session.user.email || '').toLowerCase();
    const r = await client.from('cl_members').select('*').eq('email', email).maybeSingle();
    if (r.error || !r.data || r.data.status !== 'active') {
      showOut('login');
      return say('msg', 'This account is not on the lab cleaning list. Please ask the group admin.');
    }
    me = r.data;
    startIdle();
    await client.rpc('cl_sync');                      // asks the system to draw if a draw is due (never chooses people)
    await loadCommon();
    $('v-out').hidden = true;
    setView('in');
  }

  async function loadCommon() {
    const [s, h, p, mv] = await Promise.all([
      client.from('cl_settings').select('*').eq('id', 1).maybeSingle(),
      client.from('cl_holidays').select('*').order('day'),
      client.from('cl_places').select('*').order('lab').order('sort_order').order('name'),
      client.from('cl_moves').select('*').order('to_day')
    ]);
    if (s.data) settings = s.data;
    holidays = h.data || []; places = p.data || []; moves = mv.data || [];
    await loadAsg();
  }
  async function loadAsg() {
    const from = addDays(todayIST(), -84);
    const [a, m] = await Promise.all([
      client.from('cl_assignments').select('*').gte('clean_date', from).order('clean_date').order('place_name'),
      client.from('cl_assignments').select('*').eq('member_email', me.email).order('clean_date', { ascending: false }).limit(8)
    ]);
    asg = a.data || []; myHist = m.data || [];
    dates = [...new Set(asg.map(x => x.clean_date))].sort();
    const t = todayIST();
    dIdx = dates.findIndex(d => d >= t); if (dIdx < 0) dIdx = dates.length - 1;
  }

  // upcoming cleaning dates: the saved weekday minus holidays and moved-away dates, plus dates moved to (same rule as the database)
  function upcomingDays(n) {
    const hs = new Set(holidays.map(x => x.day)), t = todayIST(), out = [];
    for (let i = 0; i <= 90 && out.length < n; i++) {
      const d = addDays(t, i); if (hs.has(d)) continue;
      const mv = moves.find(m => m.to_day === d);
      if (mv) out.push({ d, from: mv.from_day, note: mv.note });
      else if (i <= 40 && dowOf(d) === settings.clean_dow && !moves.some(m => m.from_day === d)) out.push({ d });
    }
    return out;
  }
  const nextCleaning = () => (upcomingDays(1)[0] || {}).d || null;
  const movedFrom = d => { const m = moves.find(x => x.to_day === d); return m ? m.from_day : null; };

  // ---------- status (same pill style as the member status in booking) ----------
  function statusOf(a) {
    if (a.done_at) return { k: '', t: 'Done ' + fmtTime(a.done_at) };
    const t = todayIST();
    if (Date.now() > deadlineMs(a.clean_date)) { const d = daysBetween(a.clean_date, t); return { k: 'r', t: 'Overdue' + (d > 0 ? ' · ' + d + (d === 1 ? ' day' : ' days') : '') }; }
    if (a.clean_date > t) return { k: 'd', t: 'Upcoming' };
    return { k: 'a', t: 'Pending' };
  }
  const tag = st => '<span class="bk-pill' + (st.k ? ' ' + st.k : '') + '">' + esc(st.t) + '</span>';

  // ---------- views ----------
  function chip() {
    return '<div class="bk-chip"><div class="av">' + esc(initials(me.name).slice(0, 2)) + '</div><div class="txt" style="padding-right:4px"><div class="nm">' + esc(me.name) + '</div><div class="rl">' + (me.role === 'admin' ? 'Admin' : 'Member') + ' · ' + esc(me.lab) + '</div></div>' +
      '<button class="out" id="out" title="Sign out" aria-label="Sign out"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg></button></div>';
  }
  function setView(v) {
    view = v;
    const adm = v === 'adm';
    $('v-in').hidden = adm; $('v-adm').hidden = !adm;
    const acts = $('acts'); acts.hidden = false;
    acts.innerHTML = (adm ? '<button class="bk-go ghost" id="go-back" type="button">&larr; Back to Cleaning</button>' : (me.role === 'admin' ? '<button class="bk-go" id="go-adm" type="button">Admin Panel</button>' : '')) + chip();
    $('out').addEventListener('click', () => signOut());
    if (adm) { $('go-back').addEventListener('click', async () => { await loadAsg(); setView('in'); }); showPane(pane); }
    else { if ($('go-adm')) $('go-adm').addEventListener('click', () => setView('adm')); curLab = curLab || me.lab; renderMine(); renderHist(); renderSchedule(); }
  }

  // ---------- member view ----------
  function renderMine() {
    const t = todayIST();
    const mine = asg.filter(a => a.member_email === me.email);
    const due = mine.filter(a => !a.done_at && a.clean_date <= t);
    const doneToday = mine.filter(a => a.done_at && a.clean_date === t);
    const upcoming = mine.filter(a => !a.done_at && a.clean_date > t).slice(0, 1);
    const list = [...due, ...doneToday, ...upcoming];
    if (!list.length) {
      const nd = nextCleaning();
      $('my').innerHTML = '<div class="bk-empty">You have no cleaning assigned right now.' + (nd ? ' The next cleaning day is ' + esc(dmyd(nd)) + '. Places are drawn automatically on ' + esc(dmyd(addDays(nd, -2))) + ' at 6:00 PM, and everyone is told by email.' : '') + '</div>';
      return;
    }
    $('my').innerHTML = list.map(a => {
      const st = statusOf(a);
      let line;
      if (a.done_at) line = 'Signed off at ' + fmtTime(a.done_at) + '. Thank you!';
      else if (st.k === 'r') line = 'Overdue since 12:00 noon. You get a reminder every 6:00 PM and 8:45 AM until you sign off.';
      else if (a.clean_date === t) line = 'Finish before 12:00 noon today.';
      else line = 'Finish before 12:00 noon. You can sign off on that day.';
      let btn = '';
      if (!a.done_at && a.clean_date <= t) btn = '<button class="bk-btn gold sm" type="button" data-done="' + esc(a.id) + '">I Have Cleaned This Place</button>';
      else if (a.done_at && Date.now() - Date.parse(a.done_at) < UNDO_MS) btn = '<button class="bk-btn line sm" type="button" data-undo="' + esc(a.id) + '">Undo</button>';
      return '<div class="bk-item"><b>' + esc(a.lab) + ' · ' + esc(a.place_name) + '</b><span>' + esc(dmyd(a.clean_date)) + '<br>' + esc(line) + '</span><div class="row">' + tag(st) + btn + '</div></div>';
    }).join('') + '<div class="bk-msg" id="my-msg" style="margin:0 18px 14px"></div>';
    $('my').querySelectorAll('[data-done]').forEach(b => b.addEventListener('click', () => act('cl_mark_done', b)));
    $('my').querySelectorAll('[data-undo]').forEach(b => b.addEventListener('click', () => act('cl_undo_done', b)));
  }
  async function act(fn, btn) {
    btn.disabled = true;
    const { error } = await client.rpc(fn, { p_id: btn.dataset.done || btn.dataset.undo });
    if (error) { btn.disabled = false; return say('my-msg', errText(error)); }
    await loadAsg(); renderMine(); renderHist(); renderSchedule();
  }
  function renderHist() {
    const past = myHist.filter(a => a.clean_date <= todayIST() && (a.done_at || Date.now() > deadlineMs(a.clean_date)));
    $('hist').innerHTML = past.length ? past.map(a => '<div class="bk-item"><b>' + esc(a.lab) + ' · ' + esc(a.place_name) + '</b><span>' + esc(dmyd(a.clean_date)) + '</span><div class="row">' + tag(statusOf(a)) + '</div></div>').join('')
      : '<div class="bk-empty">No past cleanings yet.</div>';
  }

  function renderSchedule() {
    const d = dates[dIdx], nd = nextCleaning(), t = todayIST();
    const cur = dates.findIndex(x => x >= t);
    $('sc-prev').disabled = !(dIdx > 0); $('sc-next').disabled = !(dIdx >= 0 && dIdx < dates.length - 1);
    $('sc-now').classList.toggle('on', d !== undefined && d === (cur < 0 ? dates[dates.length - 1] : dates[cur]));
    $('sc-h').textContent = 'Cleaning Schedule \u00b7 Both Labs';
    if (!d) {
      $('sc-sub').textContent = 'No schedule drawn yet';
      $('sc').innerHTML = '<tbody><tr><td class="bk-empty">No schedule has been drawn yet.' + (nd ? ' The first draw for ' + esc(dmyd(nd)) + ' happens automatically on ' + esc(dmyd(addDays(nd, -2))) + ' at 6:00 PM.' : '') + '</td></tr></tbody>';
      return;
    }
    const mon = addDays(d, -((dowOf(d) + 6) % 7)), sun = addDays(mon, 6);
    $('sc-sub').textContent = 'Week of ' + dmy(mon) + ' - ' + dmy(sun);
    const block = a => {
      const st = statusOf(a), mine = a.member_email === me.email;
      const can = mine && !a.done_at && a.clean_date <= t;
      const cls = 'wk-b ' + (mine ? 'mine' : 'oth') + (a.done_at ? ' done' : st.k === 'r' ? ' late' : '') + (can ? ' can' : '');
      const inner = '<span class="pl">' + esc(a.place_name) + '</span><span class="nm">' + esc(mine ? 'You (' + a.member_name + ')' : a.member_name) + '</span>' + tag(st);
      return can ? '<button type="button" class="' + cls + '" data-done="' + esc(a.id) + '" title="Click after you have cleaned this place">' + inner + '</button>' : '<div class="' + cls + '">' + inner + '</div>';
    };
    const COLS = 6;
    $('sc').innerHTML = '<thead><tr><th>Lab</th><th colspan="' + COLS + '">Place \u00b7 Assigned member \u00b7 Status</th></tr></thead><tbody>' + LABS.map(l => {
      const r = asg.filter(a => a.clean_date === d && a.lab === l);
      const np = places.filter(p => p.lab === l && p.active).length;
      const rows = Math.max(1, Math.ceil(r.length / COLS));
      let h = '';
      for (let i = 0; i < rows; i++) {
        h += '<tr' + (i === 0 ? ' class="wk-first"' : '') + '>';
        if (i === 0) h += '<td class="wk-lab" rowspan="' + rows + '"><b>' + l + '</b><small>' + (r.length || np) + ' places' + (l === me.lab ? ' \u00b7 your lab' : '') + '</small></td>';
        if (!r.length) h += '<td colspan="' + COLS + '" class="wk-none">No places were drawn for this lab on this date.</td>';
        else for (let c = 0; c < COLS; c++) { const a = r[i * COLS + c]; h += a ? '<td class="wk-c">' + block(a) + '</td>' : '<td class="wk-c wk-e"></td>'; }
        h += '</tr>';
      }
      return h;
    }).join('') + '</tbody>';
    $('sc').querySelectorAll('[data-done]').forEach(b => b.addEventListener('click', () => {
      if (confirm('Sign off ' + b.querySelector('.pl').textContent + ' as cleaned?\nYou can undo this for 30 minutes from My Cleanings.')) act('cl_mark_done', b);
    }));
  }
  $('sc-prev').addEventListener('click', () => { if (dIdx > 0) { dIdx--; renderSchedule(); } });
  $('sc-next').addEventListener('click', () => { if (dIdx < dates.length - 1) { dIdx++; renderSchedule(); } });
  $('sc-now').addEventListener('click', () => { const t = todayIST(); const i = dates.findIndex(d => d >= t); dIdx = i < 0 ? dates.length - 1 : i; renderSchedule(); });

  // ---------- admin ----------
  document.querySelectorAll('[data-pane]').forEach(b => b.addEventListener('click', () => showPane(b.dataset.pane)));
  async function showPane(p) {
    pane = p;
    document.querySelectorAll('[data-pane]').forEach(b => b.classList.toggle('on', b.dataset.pane === p));
    document.querySelectorAll('[data-p]').forEach(x => { x.hidden = x.dataset.p !== p; });
    if (p === 'plc') { await refreshPlaces(); }
    if (p === 'mem') { await refreshMembers(); }
    if (p === 'set') { renderSettings(); }
  }

  // places
  async function refreshPlaces() {
    const r = await client.from('cl_places').select('*').order('lab').order('sort_order').order('name');
    places = r.data || [];
    $('plist').innerHTML = places.length ? places.map(p =>
      '<div class="it"><div class="ph cl-ph">' + esc(p.lab) + '</div><div class="gr"><h3>' + esc(p.name) + '</h3><span>Lab ' + esc(p.lab) + '</span></div>' +
      '<span class="bk-pill' + (p.active ? '' : ' d') + '">' + (p.active ? 'ACTIVE' : 'INACTIVE') + '</span><button class="bk-btn line sm" type="button" data-pe="' + esc(p.id) + '">Edit</button></div>').join('')
      : '<div class="bk-empty">No places yet. Add the first one.</div>';
    $('plist').querySelectorAll('[data-pe]').forEach(b => b.addEventListener('click', () => editPlace(places.find(x => x.id === b.dataset.pe))));
  }
  function editPlace(p) {
    editingPlace = p || null; say('p-msg', '');
    $('p-title').textContent = p ? 'Edit Place' : 'Add New Place';
    $('p-mode').textContent = p ? 'EDIT' : 'NEW'; $('p-mode').className = 'bk-pill' + (p ? '' : ' d');
    $('p-lab').value = p ? p.lab : 'E222'; $('p-lab').disabled = !!p;
    $('p-name').value = p ? p.name : '';
    pAct = p ? p.active : true; $('p-act').classList.toggle('on', pAct);
  }
  $('p-new').addEventListener('click', () => editPlace(null));
  $('p-cancel').addEventListener('click', () => editPlace(null));
  $('p-act').addEventListener('click', () => { pAct = !pAct; $('p-act').classList.toggle('on', pAct); });
  $('p-form').addEventListener('submit', async e => {
    e.preventDefault(); const name = $('p-name').value.trim(); if (!name) return say('p-msg', 'Please enter a place name.');
    $('p-save').disabled = true;
    const wasNew = !editingPlace;
    const r = editingPlace
      ? await client.from('cl_places').update({ name, active: pAct }).eq('id', editingPlace.id)
      : await client.from('cl_places').insert({ lab: $('p-lab').value, name, active: pAct, sort_order: places.filter(p => p.lab === $('p-lab').value).length + 1 });
    $('p-save').disabled = false;
    if (r.error) return say('p-msg', /duplicate/i.test(r.error.message) ? 'This lab already has a place with that name.' : errText(r.error));
    editPlace(null); say('p-msg', wasNew ? 'Place added. It joins the next automatic draw.' : 'Place saved.', 'ok'); await refreshPlaces();
  });

  // members (same table and icon buttons as the booking members list)
  const ICON_TRASH = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><line x1="10" x2="10" y1="11" y2="17"/><line x1="14" x2="14" y1="11" y2="17"/></svg>', ICON_MAIL = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"/></svg>', ICON_EDIT = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  async function refreshMembers() {
    const r = await client.from('cl_members').select('*').order('lab').order('name');
    members = r.data || []; renderMembers();
  }
  function renderMembers() {
    const q = $('m-q').value.trim().toLowerCase();
    const list = members.filter(m => !q || m.name.toLowerCase().includes(q) || m.email.includes(q));
    $('m-count').innerHTML = 'Members <span style="font-weight:600;color:#64748b;font-size:13px">· ' + members.filter(m => m.status === 'active').length + ' active · ' + members.filter(m => m.lab === 'E222').length + ' in E222 · ' + members.filter(m => m.lab === 'E224').length + ' in E224</span>';
    const t = todayIST();
    $('mem').innerHTML = list.map(m => '<tr><td><b>' + esc(m.name) + '</b><small>' + esc(m.email) + '</small></td>' +
      '<td><span class="bk-mini">' + esc(m.lab) + '</span></td><td>' + (m.role === 'admin' ? 'Admin' : 'Member') + '</td>' +
      '<td><span class="bk-pill' + (m.status === 'active' ? '' : ' d') + '">' + m.status.toUpperCase() + '</span>' + (m.leave_until && m.leave_until >= t ? '<small>On leave until ' + esc(dmy(m.leave_until)) + '</small>' : '') + '</td>' +
      '<td style="text-align:right"><button class="bk-ib" type="button" data-minv="' + esc(m.email) + '" title="Email a link to set or reset the password" aria-label="Send password link">' + ICON_MAIL + '</button><button class="bk-ib" type="button" data-med="' + esc(m.email) + '" title="Edit member" aria-label="Edit member">' + ICON_EDIT + '</button>' +
      (m.email === me.email ? '' : '<button class="bk-ib danger" type="button" data-mdel="' + esc(m.email) + '" title="Delete member" aria-label="Delete member">' + ICON_TRASH + '</button>') + '</td></tr>').join('') || '<tr><td colspan="5" class="bk-empty">No members found.</td></tr>';
    $('mem').querySelectorAll('[data-minv]').forEach(b => b.addEventListener('click', async () => { b.disabled = true; const r = await invite(b.dataset.minv); b.disabled = false; say('m-msg', r.ok ? 'Password link sent to ' + b.dataset.minv + '.' : r.msg, r.ok ? 'ok' : 'err'); }));
    $('mem').querySelectorAll('[data-med]').forEach(b => b.addEventListener('click', () => editMember(members.find(x => x.email === b.dataset.med))));
    $('mem').querySelectorAll('[data-mdel]').forEach(b => b.addEventListener('click', async () => {
      const m = members.find(x => x.email === b.dataset.mdel);
      if (!confirm('Delete ' + m.name + ' from the cleaning rota? Their upcoming places are re-drawn by the system. Past records stay.')) return;
      const r = await client.functions.invoke('portal-invite', { body: { email: m.email, app: 'cleaning', action: 'delete' } });
      const msg = r.error ? errText(r.error) : (r.data && r.data.error);
      say('m-msg', msg || 'Member deleted.', msg ? 'err' : 'ok'); await refreshMembers();
    }));
  }
  async function invite(email) {
    try {
      const r = await client.functions.invoke('portal-invite', { body: { email, app: 'cleaning' } });
      if (r.error) return { ok: false, msg: 'Could not send the email.' };
      if (r.data && r.data.error) return { ok: false, msg: r.data.error };
      return { ok: true };
    } catch (e) { return { ok: false, msg: 'Could not send the email.' }; }
  }
  function editMember(m) {
    editingMember = m || null; say('m-msg', '');
    $('m-title').textContent = m ? 'Edit Member' : 'Add New Member';
    $('m-name').value = m ? m.name : ''; $('m-email').value = m ? m.email : ''; $('m-email').disabled = !!m;
    $('m-lab').value = m ? m.lab : 'E222'; $('m-role').value = m ? m.role : 'member';
    $('m-status').value = m ? m.status : 'active'; $('m-leave').value = m && m.leave_until ? m.leave_until : '';
    $('m-save').textContent = m ? 'Save Member' : 'Add Member';
  }
  $('m-q').addEventListener('input', renderMembers);
  $('m-new').addEventListener('click', () => editMember(null));
  $('m-cancel').addEventListener('click', () => editMember(null));
  $('m-form').addEventListener('submit', async e => {
    e.preventDefault(); const name = $('m-name').value.trim(), email = $('m-email').value.trim().toLowerCase();
    if (!name || !email) return say('m-msg', 'Please enter the name and the email.');
    $('m-save').disabled = true;
    const row = { name, lab: $('m-lab').value, role: $('m-role').value, status: $('m-status').value, leave_until: $('m-leave').value || null };
    const r = editingMember
      ? await client.from('cl_members').update(row).eq('email', email)
      : await client.from('cl_members').insert({ email, ...row });
    $('m-save').disabled = false;
    if (r.error) return say('m-msg', /duplicate/i.test(r.error.message) ? 'This email is already on the list.' : errText(r.error));
    const added = !editingMember; editMember(null);
    say('m-msg', added ? 'Member added. No email was sent. Use the mail icon if they need a login link.' : 'Member saved. Upcoming places of a member who is away or moved are re-drawn by the system.', 'ok'); await refreshMembers();
  });

  // settings
  function renderSettings() {
    $('s-dow').innerHTML = DAYFULL.map((d, i) => '<option value="' + i + '"' + (i === settings.clean_dow ? ' selected' : '') + '>' + d + '</option>').join('');
    $('g-email').value = settings.group_email || '';
    const nd = nextCleaning();
    $('s-next').textContent = nd ? 'Next cleaning: ' + fmtLong(nd) + '. Places are drawn automatically on ' + fmtDay(addDays(nd, -2)) + ' at 6:00 PM.' : '';
    renderUpcoming(); renderHolidays();
  }
  let mvFrom = null;
  function renderUpcoming() {
    const up = upcomingDays(6);
    $('ulist').innerHTML = up.length ? '<div class="cl-tw"><table class="cl-tb"><thead><tr><th>Cleaning Date</th><th>Status</th><th class="r">Actions</th></tr></thead><tbody>' + up.map(u => '<tr><td><b>' + esc(dmyd(u.d)) + '</b></td><td>' + (u.from ? '<span class="bk-pill a">Rescheduled</span> <span class="cl-sub">from ' + esc(dmy(u.from)) + (u.note ? ' (' + esc(u.note) + ')' : '') + '</span>' : '<span class="cl-sub">Usual day</span>') + '</td><td class="r"><span class="cl-acts">' +
      '<button class="bk-btn line sm" type="button" data-ur="' + esc(u.d) + '">Reschedule</button>' +
      (u.from ? '<button class="bk-btn line sm" type="button" data-uu="' + esc(u.d) + '">Put Back</button>' : '') +
      '<button class="bk-btn line sm" type="button" data-uc="' + esc(u.d) + '">Cancel</button></span></td></tr>').join('') + '</tbody></table></div>' : '<div class="bk-hint">No upcoming cleaning day. Save the cleaning weekday above.</div>';
    $('ulist').querySelectorAll('[data-ur]').forEach(b => b.addEventListener('click', () => { mvFrom = b.dataset.ur; $('u-mvt').textContent = 'Move the cleaning of ' + dmyd(mvFrom) + ' to:'; $('u-to').value = ''; $('u-note').value = ''; $('u-mv').hidden = false; say('u-msg', ''); }));
    $('ulist').querySelectorAll('[data-uc]').forEach(b => b.addEventListener('click', async () => {
      const d = b.dataset.uc;
      if (!confirm('Cancel the cleaning on ' + dmyd(d) + '? Nothing is drawn or emailed for that day. Cleaning continues on the usual day the week after.')) return;
      const r = await client.from('cl_holidays').insert({ day: d, note: 'Cancelled' });
      if (r.error) return say('u-msg', errText(r.error));
      holidays.push({ day: d, note: 'Cancelled' }); holidays.sort((x, y) => x.day < y.day ? -1 : 1);
      $('u-mv').hidden = true; say('u-msg', 'Cleaning on ' + dmyd(d) + ' is cancelled.', 'ok'); renderSettings(); await client.rpc('cl_sync');
    }));
    $('ulist').querySelectorAll('[data-uu]').forEach(b => b.addEventListener('click', async () => {
      const r = await client.rpc('cl_unmove_day', { p_to: b.dataset.uu });
      if (r.error) return say('u-msg', errText(r.error));
      await reloadMoves(); $('u-mv').hidden = true; say('u-msg', 'Put back on the usual day.', 'ok'); renderSettings(); await client.rpc('cl_sync');
    }));
  }
  async function reloadMoves() { const r = await client.from('cl_moves').select('*').order('to_day'); moves = r.data || []; await loadAsg(); }
  $('u-x').addEventListener('click', () => { $('u-mv').hidden = true; });
  $('u-go').addEventListener('click', async () => {
    const to = $('u-to').value; if (!to) return say('u-msg', 'Choose the new date.');
    $('u-go').disabled = true;
    const r = await client.rpc('cl_reschedule_day', { p_from: mvFrom, p_to: to, p_note: $('u-note').value.trim() || null });
    $('u-go').disabled = false;
    if (r.error) return say('u-msg', errText(r.error));
    await reloadMoves(); $('u-mv').hidden = true; say('u-msg', 'Cleaning moved to ' + dmyd(to) + '.', 'ok'); renderSettings(); await client.rpc('cl_sync');
  });
  function renderHolidays() {
    const t = todayIST(), up = holidays.filter(h => h.day >= t);
    $('hlist').innerHTML = up.length ? '<div class="cl-tw"><table class="cl-tb"><thead><tr><th>Date</th><th>Note</th><th class="r">Action</th></tr></thead><tbody>' + up.map(h => '<tr><td><b>' + esc(fmtLong(h.day)) + '</b></td><td><span class="cl-sub">' + (h.note ? esc(h.note) : '-') + '</span></td><td class="r"><button class="bk-btn line sm" type="button" data-hd="' + esc(h.day) + '">Restore</button></td></tr>').join('') + '</tbody></table></div>' : '<div class="bk-hint">No cancelled days or holidays ahead.</div>';
    $('hlist').querySelectorAll('[data-hd]').forEach(b => b.addEventListener('click', async () => {
      const r = await client.from('cl_holidays').delete().eq('day', b.dataset.hd);
      if (r.error) return say('h-msg', errText(r.error));
      holidays = holidays.filter(h => h.day !== b.dataset.hd); renderSettings(); await client.rpc('cl_sync');
    }));
  }
  $('s-save').addEventListener('click', async () => {
    const dow = parseInt($('s-dow').value, 10);
    const r = await client.from('cl_settings').update({ clean_dow: dow }).eq('id', 1);
    if (r.error) return say('s-msg', errText(r.error));
    settings.clean_dow = dow; say('s-msg', 'Saved. Every ' + DAYFULL[dow] + ' from now on, until you change it.', 'ok'); renderSettings(); await client.rpc('cl_sync');
  });
  $('g-save').addEventListener('click', async () => {
    const v = $('g-email').value.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) return say('g-msg', 'Please enter a valid email address.');
    const r = await client.from('cl_settings').update({ group_email: v }).eq('id', 1);
    if (r.error) return say('g-msg', errText(r.error));
    settings.group_email = v; say('g-msg', 'Saved.', 'ok');
  });
  $('h-add').addEventListener('click', async () => {
    const day = $('h-day').value; if (!day) return say('h-msg', 'Choose a date.');
    const r = await client.from('cl_holidays').insert({ day, note: $('h-note').value.trim() || null });
    if (r.error) return say('h-msg', /duplicate/i.test(r.error.message) ? 'That date is already a holiday.' : errText(r.error));
    holidays.push({ day, note: $('h-note').value.trim() || null }); holidays.sort((a, b) => a.day < b.day ? -1 : 1);
    $('h-day').value = ''; $('h-note').value = ''; say('h-msg', 'Holiday added.', 'ok'); renderSettings(); await client.rpc('cl_sync');
  });
})();
