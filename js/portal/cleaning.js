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
  const fmtDay = ds => new Date(dayMs(ds)).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'short', day: 'numeric', month: 'short' });
  const fmtLong = ds => new Date(dayMs(ds)).toLocaleDateString('en-IN', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const fmtTime = iso => { const d = istDate(Date.parse(iso)); const h = d.getUTCHours(), m = d.getUTCMinutes(); return ((h + 11) % 12 + 1) + ':' + pad(m) + ' ' + (h >= 12 ? 'PM' : 'AM'); };
  const todayIST = () => dateStr(Date.now());
  const deadlineMs = ds => Date.parse(ds + 'T12:00:00+05:30');

  // ---------- state ----------
  let client = null, session = null, me = null;
  let settings = { clean_dow: 6, group_email: '' }, holidays = [], places = [], members = [];
  let asg = [], myHist = [], dates = [], dIdx = -1;
  let view = 'out', pane = 'plc', editingPlace = null, editingMember = null, pAct = true;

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
    $('lt').textContent = { login: 'Portal Access Required', forgot: 'Forgot Password', newpw: 'Set New Password', confirm: 'Set Your Password' }[mode];
    $('ls').textContent = { login: 'Please log in with your lab credentials to see the lab cleaning rota', forgot: 'We will email you a link to choose a new password', newpw: 'Choose a new password for your account', confirm: 'Press Continue to choose your password' }[mode];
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
    const [s, h, p] = await Promise.all([
      client.from('cl_settings').select('*').eq('id', 1).maybeSingle(),
      client.from('cl_holidays').select('*').order('day'),
      client.from('cl_places').select('*').order('lab').order('sort_order').order('name')
    ]);
    if (s.data) settings = s.data;
    holidays = h.data || []; places = p.data || [];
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

  // next cleaning date: the saved weekday, skipping holidays (same rule as the database)
  function nextCleaning() {
    const hs = new Set(holidays.map(x => x.day)), t = todayIST();
    for (let i = 0; i <= 40; i++) { const d = addDays(t, i); if (dowOf(d) === settings.clean_dow && !hs.has(d)) return d; }
    return null;
  }

  // ---------- status ----------
  function statusOf(a) {
    if (a.done_at) return { k: 'ok', t: 'DONE ' + fmtTime(a.done_at) };
    const t = todayIST();
    if (Date.now() > deadlineMs(a.clean_date)) { const d = daysBetween(a.clean_date, t); return { k: 'bad', t: 'OVERDUE' + (d > 0 ? ' · ' + d + (d === 1 ? ' DAY' : ' DAYS') : '') }; }
    if (a.clean_date > t) return { k: 'up', t: 'UPCOMING' };
    return { k: 'pen', t: 'PENDING' };
  }
  const tag = st => '<span class="cl-tag ' + st.k + '">' + esc(st.t) + '</span>';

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
    acts.innerHTML = (adm ? '<button class="bk-go ghost" id="go-back" type="button">&larr; Back to Rota</button>' : (me.role === 'admin' ? '<button class="bk-go" id="go-adm" type="button">Admin Panel</button>' : '')) + chip();
    $('out').addEventListener('click', () => signOut());
    if (adm) { $('go-back').addEventListener('click', async () => { await loadAsg(); setView('in'); }); showPane(pane); }
    else { if ($('go-adm')) $('go-adm').addEventListener('click', () => setView('adm')); renderMine(); renderHist(); renderSchedule(); }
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
      $('my').innerHTML = '<div class="cl-empty">You have no cleaning assigned right now.' + (nd ? '<br>Next cleaning day: <b>' + esc(fmtLong(nd)) + '</b>. The places are drawn automatically on <b>' + esc(fmtDay(addDays(nd, -2))) + ' at 6:00 PM</b>, and you will be named in the email to the group.' : '') + '</div>';
      return;
    }
    $('my').innerHTML = list.map(a => {
      const st = statusOf(a);
      let dl;
      if (a.done_at) dl = 'Signed off at ' + fmtTime(a.done_at) + ' (IST). Thank you!';
      else if (st.k === 'bad') dl = '<b class="bad">Overdue since 12:00 noon on ' + esc(fmtDay(a.clean_date)) + '.</b> You get a reminder every evening at 6:00 PM and every morning at 8:45 AM until you mark it.';
      else if (a.clean_date === t) dl = 'Please finish <b>before 12:00 noon today</b>.';
      else dl = 'Please finish <b>before 12:00 noon</b> on ' + esc(fmtLong(a.clean_date)) + '. You can sign off on that day.';
      let btn = '';
      if (!a.done_at && a.clean_date <= t) btn = '<button class="bk-btn gold" type="button" data-done="' + esc(a.id) + '">&#10004; I Have Cleaned This Place</button>';
      else if (a.done_at && Date.now() - Date.parse(a.done_at) < UNDO_MS) btn = '<button class="bk-btn line" type="button" data-undo="' + esc(a.id) + '">Undo (within 30 minutes)</button>';
      return '<div class="cl-mine"><div class="dt"><span>' + esc(fmtLong(a.clean_date)) + '</span>' + tag(st) + '</div><div class="pl"><span class="cl-lab">' + esc(a.lab) + '</span>' + esc(a.place_name) + '</div><div class="dl">' + dl + '</div>' + btn + '</div>';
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
    $('hist').innerHTML = myHist.length ? '<table class="cl-hist">' + myHist.map(a =>
      '<tr><td class="d">' + esc(fmtDay(a.clean_date)) + '</td><td><span class="cl-lab">' + esc(a.lab) + '</span>' + esc(a.place_name) + '</td><td style="text-align:right">' + tag(statusOf(a)) + '</td></tr>').join('') + '</table>'
      : '<div class="cl-empty">Nothing here yet. Your cleanings will be listed after the first draw.</div>';
  }

  function renderSchedule() {
    const d = dates[dIdx], nd = nextCleaning();
    $('sc-prev').disabled = !(dIdx > 0); $('sc-next').disabled = !(dIdx >= 0 && dIdx < dates.length - 1);
    if (!d) {
      $('sc-h').textContent = 'Schedule'; $('sc-sub').textContent = '';
      $('sc').innerHTML = '<div class="cl-empty">No schedule has been drawn yet.' + (nd ? ' The first draw for <b>' + esc(fmtLong(nd)) + '</b> happens automatically on <b>' + esc(fmtDay(addDays(nd, -2))) + ' at 6:00 PM</b>.' : '') + '</div>';
      $('sc-note').innerHTML = noteHtml(); return;
    }
    $('sc-h').textContent = 'Schedule · ' + fmtLong(d);
    $('sc-sub').textContent = 'Drawn automatically and randomly. Deadline 12:00 noon.';
    const rows = asg.filter(a => a.clean_date === d);
    $('sc').innerHTML = '<div class="cl-labs">' + LABS.map(l => {
      const r = rows.filter(a => a.lab === l);
      return '<div><h3><span class="cl-lab">' + l + '</span>Lab ' + l + '</h3>' + (r.length ? '<table class="cl-t"><thead><tr><th>Place</th><th>Person</th><th>Status</th></tr></thead><tbody>' +
        r.map(a => '<tr class="' + (a.member_email === me.email ? 'me' : '') + '"><td>' + esc(a.place_name) + '</td><td><b>' + esc(a.member_name) + '</b></td><td>' + tag(statusOf(a)) + '</td></tr>').join('') + '</tbody></table>'
        : '<div class="cl-empty">No places drawn for this lab.</div>') + '</div>';
    }).join('') + '</div>';
    $('sc-note').innerHTML = noteHtml();
  }
  function noteHtml() {
    const nd = nextCleaning();
    return '<span>' + (nd ? 'Next cleaning: <b>' + esc(fmtLong(nd)) + '</b>. ' : '') + 'Emails to the group: 6:00 PM the evening before and 8:45 AM on the day. Not signed off by 12:00 noon: a personal reminder every evening (6:00 PM) and morning (8:45 AM) until done.</span>';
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
    $('plist').innerHTML = LABS.map(l => '<div class="cl-sec">Lab ' + l + '</div>' + (places.filter(p => p.lab === l).map(p =>
      '<div class="cl-prow' + (p.active ? '' : ' off') + '"><span class="nm">' + esc(p.name) + '</span><button class="bk-tg' + (p.active ? ' on' : '') + '" type="button" data-pt="' + esc(p.id) + '" aria-label="Active"></button><button class="bk-btn line sm" type="button" data-pe="' + esc(p.id) + '">Edit</button></div>').join('') || '<div class="cl-empty">No places yet.</div>')).join('');
    $('plist').querySelectorAll('[data-pt]').forEach(b => b.addEventListener('click', async () => {
      const p = places.find(x => x.id === b.dataset.pt); b.disabled = true;
      const u = await client.from('cl_places').update({ active: !p.active }).eq('id', p.id);
      if (u.error) say('p-msg', errText(u.error)); await refreshPlaces();
    }));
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
    const r = editingPlace
      ? await client.from('cl_places').update({ name, active: pAct }).eq('id', editingPlace.id)
      : await client.from('cl_places').insert({ lab: $('p-lab').value, name, active: pAct, sort_order: places.filter(p => p.lab === $('p-lab').value).length + 1 });
    $('p-save').disabled = false;
    if (r.error) return say('p-msg', /duplicate/i.test(r.error.message) ? 'This lab already has a place with that name.' : errText(r.error));
    say('p-msg', editingPlace ? 'Place saved.' : 'Place added. It joins the next automatic draw.', 'ok'); editPlace(null); say('p-msg', 'Saved.', 'ok'); await refreshPlaces();
  });

  // members
  async function refreshMembers() {
    const r = await client.from('cl_members').select('*').order('lab').order('name');
    members = r.data || []; renderMembers();
  }
  function renderMembers() {
    const q = $('m-q').value.trim().toLowerCase();
    const list = members.filter(m => !q || m.name.toLowerCase().includes(q) || m.email.includes(q));
    $('m-count').textContent = members.length + ' Members · ' + members.filter(m => m.lab === 'E222').length + ' in E222 · ' + members.filter(m => m.lab === 'E224').length + ' in E224';
    $('mem').innerHTML = list.map(m => '<tr><td>' + esc(m.name) + '<small>' + esc(m.email) + '</small></td>' +
      '<td><select data-f="lab" data-e="' + esc(m.email) + '" aria-label="Lab door">' + LABS.map(l => '<option' + (m.lab === l ? ' selected' : '') + '>' + l + '</option>').join('') + '</select></td>' +
      '<td><select data-f="role" data-e="' + esc(m.email) + '" aria-label="Role"><option value="member"' + (m.role === 'member' ? ' selected' : '') + '>Member</option><option value="admin"' + (m.role === 'admin' ? ' selected' : '') + '>Admin</option></select></td>' +
      '<td><select data-f="status" data-e="' + esc(m.email) + '" aria-label="Status"><option value="active"' + (m.status === 'active' ? ' selected' : '') + '>Active</option><option value="disabled"' + (m.status === 'disabled' ? ' selected' : '') + '>Disabled</option></select></td>' +
      '<td><input type="date" data-f="leave_until" data-e="' + esc(m.email) + '" value="' + esc(m.leave_until || '') + '" aria-label="On leave until"></td>' +
      '<td><button class="bk-btn line sm" type="button" data-minv="' + esc(m.email) + '" title="Send the member a link to set their password" aria-label="Send login link">&#9993;</button> <button class="bk-btn line sm" type="button" data-med="' + esc(m.email) + '">Edit</button> <button class="bk-btn line sm" type="button" data-mdel="' + esc(m.email) + '" aria-label="Delete">&#128465;</button></td></tr>').join('') || '<tr><td colspan="6" class="bk-empty">No members yet.</td></tr>';
    $('mem').querySelectorAll('select[data-f],input[data-f]').forEach(el => el.addEventListener('change', async () => {
      const v = el.dataset.f === 'leave_until' ? (el.value || null) : el.value;
      const u = await client.from('cl_members').update({ [el.dataset.f]: v }).eq('email', el.dataset.e);
      say('m-msg', u.error ? errText(u.error) : 'Saved. Upcoming places of a member who is away or moved are re-drawn by the system.', u.error ? 'err' : 'ok');
      await refreshMembers();
    }));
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
    $('m-save').textContent = m ? 'Save Member' : 'Add Member';
  }
  $('m-q').addEventListener('input', renderMembers);
  $('m-new').addEventListener('click', () => editMember(null));
  $('m-cancel').addEventListener('click', () => editMember(null));
  $('m-form').addEventListener('submit', async e => {
    e.preventDefault(); const name = $('m-name').value.trim(), email = $('m-email').value.trim().toLowerCase();
    if (!name || !email) return say('m-msg', 'Please enter the name and the email.');
    $('m-save').disabled = true;
    const r = editingMember
      ? await client.from('cl_members').update({ name, lab: $('m-lab').value, role: $('m-role').value }).eq('email', email)
      : await client.from('cl_members').insert({ email, name, lab: $('m-lab').value, role: $('m-role').value });
    $('m-save').disabled = false;
    if (r.error) return say('m-msg', /duplicate/i.test(r.error.message) ? 'This email is already on the list.' : errText(r.error));
    const added = !editingMember; editMember(null);
    say('m-msg', added ? 'Member added. No email was sent. Use the mail icon if they need a login link.' : 'Member saved.', 'ok'); await refreshMembers();
  });

  // settings
  function renderSettings() {
    $('s-dow').innerHTML = DAYFULL.map((d, i) => '<option value="' + i + '"' + (i === settings.clean_dow ? ' selected' : '') + '>' + d + '</option>').join('');
    $('g-email').value = settings.group_email || '';
    const nd = nextCleaning();
    $('s-next').textContent = nd ? 'Next cleaning: ' + fmtLong(nd) + '. Places are drawn automatically on ' + fmtDay(addDays(nd, -2)) + ' at 6:00 PM.' : '';
    renderHolidays();
  }
  function renderHolidays() {
    const t = todayIST(), up = holidays.filter(h => h.day >= t);
    $('hlist').innerHTML = up.length ? up.map(h => '<div class="cl-hrow"><span><b>' + esc(fmtLong(h.day)) + '</b>' + (h.note ? ' · ' + esc(h.note) : '') + '</span><button class="bk-btn line sm" type="button" data-hd="' + esc(h.day) + '">Remove</button></div>').join('') : '<div class="bk-hint">No upcoming holidays.</div>';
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
