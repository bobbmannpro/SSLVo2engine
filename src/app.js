(function () {
  const A = window.VO2, M = window.RMR;
  const KEY = 'ssl_vo2_v1';
  const ZCOL = ['#7dd3fc', '#4ade80', '#facc15', '#fb923c', '#f87171', '#c084fc'];
  const $ = s => document.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

  // ---------- state ----------
  const defaults = () => ({
    profiles: [], tests: [],
    settings: { tech: 'Bobby Manning', limits: { ...A.DEFAULT_LIMITS }, zoneRule: JSON.parse(JSON.stringify(A.DEFAULT_ZONE_RULE)), standards: JSON.parse(JSON.stringify(A.STANDARDS)), sim: { on: false, factor: 1, vo2max: 50, hrrest: 62, rmrKind: 'calm' } }
  });
  let S;
  try { S = JSON.parse(localStorage.getItem(KEY)) || defaults(); } catch (e) { S = defaults(); }
  function fixSettings() {
    if (!S || typeof S !== 'object') S = defaults();
    S.profiles = S.profiles || []; S.tests = S.tests || [];
    S.settings = Object.assign(defaults().settings, S.settings);
    S.settings.sim = Object.assign({ on: false, factor: 1, vo2max: 50, hrrest: 62 }, S.settings.sim);
    if (!S.settings.standards || !S.settings.standards.female) S.settings.standards = JSON.parse(JSON.stringify(A.STANDARDS));
  }
  fixSettings();
  // Computer program link (when the app is opened from ssl_vo2_server.py). Otherwise phone-only storage.
  const SRV = { on: false, ver: -1, pin: '', saving: false, dirty: false, t: null, lost: false };
  try { SRV.pin = localStorage.getItem('ssl_vo2_pin') || ''; } catch (e) { }
  // Phone pairing: the laptop's QR code opens  http://<laptop>:<port>/#pin=1234  → keep the PIN, clean the address.
  { const m = /[#&]pin=(\d+)/.exec(location.hash); if (m) { SRV.pin = m[1]; try { localStorage.setItem('ssl_vo2_pin', SRV.pin); } catch (e) { } history.replaceState(null, '', location.pathname); } }
  const wantQr = location.hash === '#qr'; if (wantQr) history.replaceState(null, '', location.pathname);
  // Two devices (laptop + phone) can edit the same test at once. On a clash, keep both: re-apply my changes on top of theirs.
  const isObj = x => x && typeof x === 'object' && !Array.isArray(x), J = x => JSON.stringify(x);
  function merge3(base, mine, theirs) {
    if (J(mine) === J(base)) return theirs;
    if (J(theirs) === J(base)) return mine;
    if (isObj(mine) && isObj(theirs)) {
      const b = isObj(base) ? base : {}, out = {};
      for (const k of new Set([...Object.keys(mine), ...Object.keys(theirs), ...Object.keys(b)])) {
        const v = merge3(b[k], mine[k], theirs[k]); if (v !== undefined) out[k] = v;
      }
      // Stage log: a heart rate someone typed beats one the program caught by itself, whichever device saved last.
      if (mine.auto || theirs.auto) for (const k of ['hr1', 'hr2']) {
        const am = (mine.auto || {})[k], at = (theirs.auto || {})[k], has = x => x !== '' && x != null;
        if (!!am === !!at || !has(mine[k]) || !has(theirs[k])) continue;
        out[k] = am ? theirs[k] : mine[k]; if (out.auto) { out.auto = { ...out.auto }; delete out.auto[k]; }
      }
      return out;
    }
    const byId = a => Array.isArray(a) && a.every(x => isObj(x) && x.id);
    if (byId(mine) && byId(theirs)) {
      const b = byId(base) ? base : [], bm = new Map(b.map(x => [x.id, x])), mm = new Map(mine.map(x => [x.id, x])), tm = new Map(theirs.map(x => [x.id, x]));
      const out = [];
      for (const x of theirs) { if (bm.has(x.id) && !mm.has(x.id)) continue; const v = merge3(bm.get(x.id), mm.get(x.id), x); if (v !== undefined) out.push(v); }
      for (const x of mine) if (!tm.has(x.id) && !bm.has(x.id)) out.push(x);
      return out;
    }
    return mine; // same field changed on both: the newest edit (this device) wins
  }
  // Every device runs the test clock on the computer's time, so a phone whose own clock is a minute off still shows the right stage.
  const CLK = { off: 0, rtt: Infinity, at: 0 }, now = () => Date.now() + CLK.off;
  const api = async (path, opt = {}) => {
    const t0 = Date.now();
    const r = await fetch(path, Object.assign({}, opt, { headers: Object.assign({ 'X-PIN': SRV.pin, 'Content-Type': 'application/json' }, opt.headers || {}) }));
    const t1 = Date.now(), srv = +r.headers.get('X-Now'), rtt = t1 - t0;
    if (srv && (rtt <= CLK.rtt || t1 - CLK.at > 60000)) { CLK.off = Math.round(srv - (t0 + t1) / 2); CLK.rtt = rtt; CLK.at = t1; }
    return r;
  };
  const cacheLocal = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); return true; } catch (e) { return false; } };
  const save = () => { const ok = cacheLocal(); if (SRV.on) { SRV.dirty = true; clearTimeout(SRV.t); SRV.t = setTimeout(push, 300); } else if (!ok) toast('Could not save (storage full or blocked)'); };
  async function push() {
    if (SRV.saving) { clearTimeout(SRV.t); SRV.t = setTimeout(push, 300); return; }
    SRV.saving = true;
    try {
      const r = await api('/api/state', { method: 'PUT', body: JSON.stringify({ base: SRV.ver, data: S }) });
      if (r.status === 200) { SRV.ver = (await r.json()).version; SRV.base = J(S); SRV.dirty = false; if (SRV.lost) { SRV.lost = false; toast('Computer connected again ✔'); } }
      else if (r.status === 409) { const j = await r.json(); S = SRV.base ? merge3(JSON.parse(SRV.base), S, j.data) : j.data; fixSettings(); SRV.ver = j.version; SRV.base = J(j.data); SRV.saving = false; SRV.needRender = true; return push(); }
      else if (r.status === 401 || r.status === 429) { SRV.dirty = false; view = { name: 'pin' }; render(); }
    } catch (e) { if (!SRV.lost) toast('Computer not reachable. Saved on this device and will retry.'); SRV.lost = true; clearTimeout(SRV.t); SRV.t = setTimeout(push, 5000); }
    SRV.saving = false;
  }
  async function poll() {
    if (!SRV.on || SRV.dirty || SRV.saving || view.name === 'pin') return;
    try {
      const r = await api('/api/state?since=' + SRV.ver); if (r.status !== 200) return;
      const j = await r.json();
      if (!j.unchanged && j.data && !SRV.dirty) { S = j.data; fixSettings(); SRV.ver = j.version; SRV.base = J(j.data); cacheLocal(); SRV.needRender = true; }
      const ae = document.activeElement;
      if (SRV.needRender && !(ae && /INPUT|TEXTAREA|SELECT/.test(ae.tagName))) { SRV.needRender = false; render(); }
    } catch (e) { }
  }
  async function connect() {
    let r;
    try { r = await api('/api/state?since=-1'); } catch (e) { SRV.on = false; return render(); }
    if (r.status === 401 || r.status === 429) { view = { name: 'pin' }; return render(); }
    const j = await r.json(); SRV.ver = j.version;
    if (j.data) { S = j.data; SRV.base = J(j.data); fixSettings(); cacheLocal(); }
    else { SRV.dirty = true; await push(); toast(S.profiles.length ? 'Copied this device\'s clients to the computer' : 'Connected to the computer'); }
    if (view.name === 'pin') view = { name: 'clients' };
    if (wantQr && SRV.qr) view = { name: 'qr' };
    render();
    if (!SRV.pollTimer) SRV.pollTimer = setInterval(poll, 3000);
  }
  async function boot() {
    if (/^https?:/.test(location.protocol)) {
      try { const j = await (await fetch('/api/ping', { cache: 'no-store' })).json(); if (j && j.app === 'ssl-vo2') SRV.on = true; } catch (e) { }
    }
    if (SRV.on) { try { const r = await fetch('/api/qrinfo'); if (r.ok) { SRV.qr = await r.json(); SRV.pin = SRV.qr.pin; try { localStorage.setItem('ssl_vo2_pin', SRV.pin); } catch (e) { } } } catch (e) { } }
    if (SRV.on) return connect();
    render();
  }
  let view = { name: 'clients' }, step = 'pre', timer = null, charts = [];
  const profile = id => S.profiles.find(p => p.id === id);
  const test = id => S.tests.find(t => t.id === id);
  // Dates are the day it is here, not in London: after 6 pm in Dallas the UTC date is already tomorrow.
  const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const atNoon = day => new Date(String(day).slice(0, 10) + 'T12:00:00');
  // Age today, or on the day of a test (so an old report keeps the age it was made with).
  const ageOf = (dob, on) => { if (!dob) return null; const d = atNoon(dob), n = on ? atNoon(on) : new Date(); if (isNaN(d) || isNaN(n)) return null; let a = n.getFullYear() - d.getFullYear(); if (n < new Date(n.getFullYear(), d.getMonth(), d.getDate())) a--; return a; };
  const fix = (v, d = 1) => v == null || isNaN(v) ? '–' : (+v).toFixed(d);
  function toast(m) { const t = document.createElement('div'); t.textContent = m; t.style.cssText = 'position:fixed;top:12px;left:50%;transform:translateX(-50%);background:#000;color:#fff;padding:10px 16px;border-radius:12px;z-index:99;border:1px solid #2dd4bf'; document.body.appendChild(t); setTimeout(() => t.remove(), 2600); }
  function download(name, blob) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500); }

  // ---------- render ----------
  let lastKey = '', devTimer = null, liveTimer = null, liveChart = null, liveSeq = 0, liveBuf = [], replayTid = null;
  function render() {
    const y0 = window.scrollY;
    if (liveTimer) { clearInterval(liveTimer); liveTimer = null; } liveChart = null;
    charts.forEach(c => { try { c.destroy(); } catch (e) { } }); charts = [];
    if (timer && !(view.name === 'test' && step === 'run')) { clearInterval(timer); timer = null; }
    const v = view.name;
    let html = '';
    if (v === 'clients') html = clientsView();
    else if (v === 'client') html = clientView();
    else if (v === 'tests') html = testsView();
    else if (v === 'settings') html = settingsView();
    else if (v === 'test') html = testView();
    else if (v === 'pin') html = pinView();
    else if (v === 'qr') html = qrView();
    if (devTimer && v !== 'settings') { clearInterval(devTimer); devTimer = null; }
    const ae = document.activeElement, typing = ae && ae.dataset && ae.dataset.lg ? { key: ae.dataset.lg, v: ae.value } : null, cueFocus = ae && ae.id === 'cueIn';
    $('#app').innerHTML = html + (v === 'pin' ? '' : navHtml());
    if (typing) { const e = document.querySelector(`[data-lg="${typing.key}"]`); if (e) { e.value = typing.v; e.focus(); } }
    if (SRV.on && v === 'settings') loadDevice();
    if (SRV.on && v === 'test') loadKorrList();   // only where the list is on the screen
    if (replayTid && !(v === 'test' && step === 'data' && view.id === replayTid)) { replayTid = null; api('/api/sim/reset', { method: 'POST', body: '{}' }).catch(() => { }); }
    if (replayTid) { pollLive(); liveTimer = setInterval(pollLive, 1000); }
    const rmr = v === 'test' && isRmr(test(view.id));
    if (rmr) { if (step === 'run') rmrStart(); else if (step === 'report') rmrChart(); }
    else if (v === 'test' && step === 'run') { startTick(); paintCue(); if (cueFocus && $('#cueIn')) $('#cueIn').focus(); }
    if (v === 'test' && step === 'report' && !rmr) drawCharts();
    const key = view.name + (view.id || '') + step; if (key !== lastKey) window.scrollTo(0, 0); else window.scrollTo(0, y0); lastKey = key;
  }
  const navHtml = () => `<div class="nav noprint">${[['clients', '👥'], ['tests', '📋'], ['settings', '⚙️']].map(([n, i]) => `<button data-act="nav" data-v="${n}" class="${view.name === n ? 'on' : ''}">${i}</button>`).join('')}</div>`;

  // ---------- clients ----------
  // ---- test status: 🔴 live, ⏸ paused, ✔ done, ⚪ not started ----
  function tState(t) {
    const r = t.run;
    if (r && r.startedAt && !r.done) return { k: 'live', icon: '🔴', label: 'LIVE', color: '#ef4444' };
    if (r && r.acc && !r.done) return { k: 'paused', icon: '⏸', label: 'Paused', color: '#f59e0b' };
    if (t.rows || (r && r.done)) return { k: 'done', icon: '✔', label: t.rows ? 'Done · data' : 'Ended', color: '#22c55e' };
    return { k: 'new', icon: '⚪', label: 'Not started', color: '#8fa3b8' };
  }
  const badge = t => { const st = tState(t); return `<span class="pill" style="background:${st.color}22;color:${st.color};border:1px solid ${st.color}">${st.icon} ${st.label}</span>`; };
  function liveBanner(list) {
    return list.filter(t => tState(t).k === 'live').map(t => `<button class="big" data-act="openLive" data-id="${t.id}" style="background:#ef4444;border-color:#ef4444;color:#fff;margin:6px 0;animation:pulse 1.4s infinite">🔴 LIVE TEST · ${esc((profile(t.profileId) || {}).name)} · ${esc(t.protocol.name)} ›</button>`).join('');
  }
  const testRow = (t, title, sub) => `<div class="card row" data-act="openTest" data-id="${t.id}" style="border-left:6px solid ${tState(t).color}"><div style="font-size:26px">${isRmr(t) ? '🫁' : t.protocol.mode === 'bike' ? '🚴' : '🏃'}</div><div class="grow"><b>${title}</b><div class="muted">${sub}</div><div style="margin-top:4px">${badge(t)}</div></div>›</div>`;
  const isRmr = t => !!(t && t.protocol && t.protocol.mode === 'rmr');
  function clientsView() {
    return `<h1>👥 Clients</h1>${liveBanner(S.tests)}<button class="pri big" data-act="newClient">＋ New client</button>` +
      (S.profiles.length ? S.profiles.map(p => `<div class="card row" data-act="openClient" data-id="${p.id}"><div style="font-size:28px">${p.sex === 'female' ? '🏃‍♀️' : '🏃'}</div><div class="grow"><b>${esc(p.name)}</b> ${S.tests.some(t => t.profileId === p.id && tState(t).k === 'live') ? '<span class="pill" style="background:#ef4444;color:#fff">🔴 LIVE</span>' : ''}<div class="muted">${ageOf(p.dob) ?? '?'} yrs · ${S.tests.filter(t => t.profileId === p.id).length} tests</div></div><div>›</div></div>`).join('') : '<p class="muted">No clients yet.</p>');
  }
  function clientView() {
    const p = view.id === 'new' ? { id: uid(), name: '', dob: '', sex: 'male', email: '', phone: '', heightIn: '', weightLb: '', _new: true } : profile(view.id);
    if (!p) { view = { name: 'clients' }; return clientsView(); }
    view.draft = view.draft || p;
    const f = (k, lbl, type = 'text') => `<label>${lbl}</label><input type="${type}" data-pf="${k}" value="${esc(view.draft[k])}">`;
    const tests = S.tests.filter(t => t.profileId === p.id).sort((a, b) => b.date.localeCompare(a.date));
    return `<div class="row"><button data-act="nav" data-v="clients">‹</button><h1 class="grow">${esc(p.name || 'New client')}</h1></div>
    <div class="card">${f('name', 'Name')}<div class="grid2"><div>${f('dob', 'Date of birth', 'date')}</div><div><label>Sex (for fitness standards)</label><select data-pf="sex"><option value="male" ${view.draft.sex === 'male' ? 'selected' : ''}>Male</option><option value="female" ${view.draft.sex === 'female' ? 'selected' : ''}>Female</option></select></div></div>
    ${f('email', 'Email', 'email')}${f('phone', 'Phone', 'tel')}
    <div class="grid2"><div>${f('heightIn', 'Height (in)', 'number')}</div><div>${f('weightLb', 'Weight (lb)', 'number')}</div></div>
    <div class="row" style="margin-top:10px"><button class="pri grow" data-act="saveClient">💾 Save</button>${p._new ? '' : '<button class="bad" data-act="delClient">🗑</button>'}</div></div>
    ${p._new ? '' : liveBanner(tests) + `<button class="pri big" data-act="newTest" data-id="${p.id}">▶️ New test</button><button class="big" data-act="newRmr" data-id="${p.id}" style="margin-top:8px;background:#7c3aed;border-color:#7c3aed;color:#fff">🫁 New RMR test</button>` + tests.map(t => testRow(t, esc(t.protocol.name), t.date)).join('')}`;
  }
  function testsView() {
    const ts = S.tests.slice().sort((a, b) => b.date.localeCompare(a.date));
    return `<h1>📋 All tests</h1>${liveBanner(ts)}` + (ts.length ? ts.map(t => testRow(t, esc((profile(t.profileId) || {}).name), esc(t.protocol.name) + ' · ' + t.date)).join('') : '<p class="muted">No tests yet.</p>') +
      `<div class="card"><b>💾 Backup</b><div class="row" style="margin-top:8px"><button class="grow" data-act="backup">Export all</button><button class="grow" data-act="restore">Import backup</button></div><input type="file" id="restoreFile" accept=".json" class="hide"></div>`;
  }

  // ---------- phone QR (laptop only) ----------
  const qrSvg = url => { const q = qrcode(0, 'M'); q.addData(url); q.make(); return q.createSvgTag({ cellSize: 8, margin: 3, scalable: true }); };
  const qrCard = (big) => !SRV.qr ? '' : SRV.qr.urls.length ? SRV.qr.urls.map(u => `<div class="card" style="text-align:center"><div style="background:#fff;border-radius:14px;padding:10px;max-width:${big ? 360 : 260}px;margin:0 auto">${qrSvg(u)}</div>
      <p style="font-size:18px;margin:12px 0 4px">📷 Point your phone camera here</p><p class="muted">Phone must be on the same Wi-Fi. Then tap ⋮ → <b>Add to Home screen</b> for a one-tap icon.</p></div>`).join('') : '<div class="card"><p>Phones are switched off (the program was started with --host 127.0.0.1).</p></div>';
  function qrView() {
    return `<h1>📱 Watch on your phone</h1>${qrCard(true)}<button class="pri big" data-act="nav" data-v="clients">👥 Go to clients</button>`;
  }
  function pinView() {
    return `<h1>🔒 SSL VO2 Lab</h1><div class="card"><p>Enter the PIN shown in the program window on the computer.</p><input id="pinIn" type="tel" inputmode="numeric" maxlength="8" style="font-size:28px;text-align:center;letter-spacing:8px"><button class="pri big" style="margin-top:10px" data-act="pinGo">Unlock</button></div>`;
  }
  async function loadKorrList() {
    const box = $('#korrList'); if (!box) return;
    try {
      const j = await (await api('/api/korr/files')).json(), rm = isRmr(test(view.id)); j.files = (j.files || []).filter(f => /rmrcp/i.test(f.name) === rm);
      if (!j.exists) { box.innerHTML = `<p class="warn">Folder not found: ${esc(j.dir)}. Set it in ⚙️ Settings.</p>`; return; }
      box.innerHTML = `<p class="muted">From ${esc(j.dir)}</p>` + (j.files.length ? j.files.slice(0, 20).map(f => `<div class="card row" data-act="korrPick" data-name="${esc(f.name)}" style="margin:6px 0"><div style="font-size:22px">📄</div><div class="grow" style="word-break:break-all"><b>${esc(f.name)}</b><div class="muted">${new Date(f.mtime * 1000).toLocaleString()}</div></div></div>`).join('') : '<p class="muted">No ' + (rm ? 'RMR' : 'VO2') + ' files there yet.</p>');
    } catch (e) { box.innerHTML = '<p class="warn">Could not reach the computer.</p>'; }
  }
  async function loadDevice() {
    const box = $('#devBox'); if (!box) return;
    try {
      const [pj, sj] = await Promise.all([api('/api/serial/ports').then(r => r.json()), api('/api/serial/status').then(r => r.json())]);
      const opts = pj.ports.map(p => `<option value="${esc(p.device)}">${esc(p.device)} · ${esc(p.description)}</option>`).join('');
      box.innerHTML = !pj.available ? `<p class="warn">${esc(pj.note)}</p>` :
        `<label>Port</label><select id="devPort">${opts || '<option value="">No ports found</option>'}</select>
        <label>Speed (baud)</label><select id="devBaud">${[115200, 57600, 38400, 19200, 9600, 230400].map(b => `<option>${b}</option>`).join('')}</select>
        <div class="row" style="margin-top:8px"><button class="pri grow" data-act="devStart">⏺ Record</button><button class="grow" data-act="devStop">⏹ Stop</button></div>
        <div id="devStat" class="muted" style="margin-top:8px"></div>`;
      showDev(sj);
      api('/api/korr/files').then(r => r.json()).then(j => { const k = $('#korrDir'); if (k && !k.value) k.value = j.dir || ''; }).catch(() => { });
      if (!devTimer) devTimer = setInterval(async () => { try { showDev(await (await api('/api/serial/status')).json()); } catch (e) { } }, 1000);
    } catch (e) { box.innerHTML = '<p class="warn">Could not reach the computer.</p>'; }
  }
  function showDev(sj) {
    const el = $('#devStat'); if (!el) return;
    el.innerHTML = sj.recording ? `<span class="pill high">● REC</span> ${esc(sj.port)} @ ${sj.baud} · ${sj.seconds}s · <b>${sj.bytes}</b> bytes<br><code style="word-break:break-all">${esc(sj.lastHex)}</code>`
      : (sj.path ? `Last capture: ${sj.bytes} bytes saved to ${esc(sj.path)}` : 'Not recording.') + (sj.error ? `<br><span class="warn">${esc(sj.error)}</span>` : '');
  }
  function importCsv(t, txt, label) {
    const rr = M.parseRmrCsv(txt);
    if (isRmr(t)) return rmrImport(t, rr, label);
    if (rr.length) return toast('That is an RMR file. Open or start an RMR test for it.');
    const rows = A.parseKorrCsv(txt); if (rows.length < 5) return toast('That does not look like a KORR CSV');
    t.rows = rows; t.source = label || ''; t.clean = { trimStart: 0, trimEnd: null, exclude: [] };
    afterRows(t); save(); render();
  }
  // After data is loaded: fill speed from the protocol when the export has none, and fill empty HR1/HR2 from the rows.
  function afterRows(t) {
    t.speedFromProtocol = false;
    const P = t.protocol, sec = +P.stageSec || 120, ph = A.splitPhases(t.rows), endT = ph.test.length ? ph.test[ph.test.length - 1].t : 0;
    if (!P.manual && P.mode === 'run' && t.rows.every(r => r.speed == null)) {
      t.rows.forEach(r => { if (r.t <= endT) { const i = Math.floor(r.t / sec); r.speed = +(P.startSpeed + i * P.speedStep).toFixed(1); r.incline = P.incline + i * (P.inclineStep || 0); } else { r.speed = 0; r.incline = 0; } });
      t.speedFromProtocol = true;
    }
    const n = fillHrFromRows(t);
    toast(t.rows.length + ' rows loaded' + (n ? ` · ❤️ ${n} heart rates filled` : ''));
  }
  // HR1 = heart rate at the HR1 time of each stage, HR2 = heart rate at the end of the stage (or when the test ended).
  // Only fills boxes that are still empty, so anything typed or captured live is kept.
  function fillHrFromRows(t) {
    const P = t.protocol; if (!t.rows || P.manual) return 0;
    const sec = +P.stageSec || 120, E = evTimes(P), ph = A.splitPhases(t.rows), test = ph.test; if (!test.length) return 0;
    const endT = test[test.length - 1].t;
    const hrAt = x => { let b = null; test.forEach(r => { const d = Math.abs(r.t - x); if (r.hr != null && (!b || d < b.d)) b = { d, hr: r.hr }; }); return b && b.d <= 10 ? Math.round(b.hr) : null; };
    let filled = 0; t.log = t.log || {};
    for (let i = 0; i * sec < endT; i++) {
      const n = i + 1, L = (t.log[n] = t.log[n] || {}), s0 = i * sec;
      const set = (k, v) => { if (v != null && (L[k] === '' || L[k] == null)) { L[k] = v; filled++; } };
      if (s0 + E.hr1 <= endT) set('hr1', hrAt(s0 + E.hr1 - 1));
      set('hr2', hrAt(Math.min(s0 + E.hr2 - 1, endT)));
    }
    return filled;
  }

  // ---------- settings ----------
  function settingsView() {
    const L = S.settings.limits, Z = S.settings.zoneRule;
    const comp = SRV.on ? (SRV.qr ? `<div class="card"><h2>📱 Phone</h2></div>${qrCard(false)}` : '') + `<div class="card"><h2>🖥️ Computer</h2><p class="muted"><span class="pill ok">● linked</span> Clients and tests are shared through the computer program.</p>
      <label>KORR export folder on the computer</label><div class="row"><input id="korrDir" class="grow" placeholder="C:\\Users\\...\\Cardio Coach Tests"><button class="sm" data-act="korrDirSave">Save</button></div>
      <h3>❤️ Heart rate strap (Bluetooth)</h3>
      ${window.isSecureContext && navigator.bluetooth ? (strapDev ? `<p><span class="pill ok">● ${esc(strapDev.name)}</span> HR <b id="strapHr">–</b> bpm · sending to phones</p><p class="muted">Keep this browser tab open on the laptop during the test.</p>` : `<button class="pri" data-act="strapConnect">❤️ Connect strap (Polar H10)</button><p class="muted">Wet the strap, put it on, then connect. Keep this tab open on the laptop during the test.</p>`) : `<p class="muted">Connect the strap from the laptop (open http://localhost:8765 there). Its heart rate then shows here and fills HR1/HR2 automatically.</p>`}
      <h3>🧪 Simulator (practice without the CardioCoach)</h3>
      <label><input type="checkbox" style="width:auto" data-sim="on" ${S.settings.sim.on ? 'checked' : ''}> Use simulated CardioCoach data during tests</label>
      <div class="grid3"><div><label>Speed</label><select data-sim="factor">${[1, 5, 10, 20].map(f => `<option value="${f}" ${+S.settings.sim.factor === f ? 'selected' : ''}>${f}×</option>`).join('')}</select></div><div><label>VO2 max to simulate</label><input type="number" data-sim="vo2max" value="${S.settings.sim.vo2max}"></div><div><label>Resting HR</label><input type="number" data-sim="hrrest" value="${S.settings.sim.hrrest}"></div></div>
      <label>🫁 Pretend RMR client</label><select data-sim="rmrKind">${[['calm', '😌 Calm: steady by 10 min'], ['restless', '😬 Restless: settles late'], ['never', '🌀 Never steady'], ['leak', '👃 Nose clip off (air leak)']].map(([k, l]) => `<option value="${k}" ${S.settings.sim.rmrKind === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <p class="muted">Speed above 1× also speeds up the test clock, so a 20-minute test takes 2 minutes at 10×.</p>
      <h3>🔌 CardioCoach port recorder (read-only)</h3><p class="muted">Close the KORR program first. Records raw bytes to a dated file on the computer. Never sends anything to the device. Don't use during a client test.</p><div id="devBox" class="muted">Loading…</div></div>`
      : `<div class="card muted">📱 Phone-only mode: data stays on this device. Run the computer program to share data between phone and computer.</div>`;
    return `<h1>⚙️ Settings</h1>${comp}
    <div class="card"><label>Technician name</label><input data-sf="tech" value="${esc(S.settings.tech)}"></div>
    <div class="card"><h2>🩺 Pre-test limits</h2><p class="muted">Warnings only. You can still test with an override note.</p>
    <div class="grid3"><div><label>Resting HR &lt; bpm</label><input type="number" data-sl="restHr" value="${L.restHr}"></div><div><label>Resting VO2 &lt;</label><input type="number" data-sl="restVo2" value="${L.restVo2}"></div><div><label>Lactate &lt; mmol/L</label><input type="number" step="0.1" data-sl="restLactate" value="${L.restLactate}"></div></div></div>
    <div class="card"><h2>🎯 Zones</h2><p class="muted">Zones use Kristen's RER method, the same as the 🏁 Final report: each boundary is the average heart rate where RER is within 0.025 of its target (run 0.75 / 0.85 / 0.95 / 1.00 / 1.05 / 1.10, bike 0.85 / 0.90 / 0.95 / 1.00 / 1.05 / 1.10).</p></div>
    <div class="card"><h2>📊 Fitness standards</h2><p class="muted">VO2 max cut-offs for Low, Fair, Good, Excellent, Superior, per sex and age bracket. Loaded from Kristen's workbook tables (male and female, all ages).</p>
    <textarea id="stdJson" style="min-height:140px;font-family:monospace;font-size:13px">${esc(JSON.stringify(S.settings.standards, null, 1))}</textarea><button class="sm" data-act="saveStd" style="margin-top:6px">Save standards</button></div>`;
  }

  // ---------- test ----------
  function newTest(pid, proto) {
    const t = { id: uid(), profileId: pid, date: localDay(), protocol: JSON.parse(JSON.stringify(proto || A.PROTOCOLS.runMax)), pre: {}, log: {}, run: null, rows: null, clean: { trimStart: 0, trimEnd: null, exclude: [] }, over: {}, coach: { strengths: '', limiters: '', priority: '' }, notes: '' };
    S.tests.push(t); save(); view = { name: 'test', id: t.id }; step = 'pre'; render();
  }
  function testView() {
    const t = test(view.id); if (!t) { view = { name: 'tests' }; return testsView(); }
    const p = profile(t.profileId);
    if (isRmr(t)) return rmrView(t, p);
    const st = (k, i) => `<button data-act="step" data-s="${k}" class="${step === k ? 'on' : ''}">${i}</button>`;
    return `<div class="row noprint"><button data-act="openClient" data-id="${p.id}">‹</button><div class="grow"><b>${esc(p.name)}</b><div class="muted">${t.date} · ${esc(t.protocol.name)}</div></div></div>
    <div class="steps noprint">${st('pre', '🩺')}${st('proto', '🛠')}${st('run', '⏱')}${st('data', '📥')}${st('report', '📄')}</div>` +
      ({ pre: preView, proto: protoView, run: runView, data: dataView, report: reportView }[step])(t, p);
  }

  function preView(t, p) {
    const chk = A.pretestCheck(t.pre, S.settings.limits);
    const f = (k, lbl, type = 'number', extra = '') => `<label>${lbl}</label><input type="${type}" ${extra} data-t="pre.${k}" value="${esc(t.pre[k])}">`;
    const yn = (k, lbl) => `<label>${lbl}</label><select data-t="pre.${k}"><option value="">–</option><option ${t.pre[k] === 'No' ? 'selected' : ''}>No</option><option ${t.pre[k] === 'Yes' ? 'selected' : ''}>Yes</option></select>`;
    return `<h1>🩺 Pre-test</h1>${SRV.on ? restCardHtml() : ''}<div class="card"><h2>Resting readings</h2>
    <div class="grid3"><div>${f('restHr', 'HR (bpm)')}</div><div>${f('restVo2', 'VO2', 'number', 'step="0.1"')}</div><div>${f('restLactate', 'Lactate', 'number', 'step="0.1"')}</div></div>
    <div id="chk" class="row" style="margin-top:10px">${chkHtml(chk)}</div>
    <label>Note if any reading is outside the limit</label><input data-t="pre.override" value="${esc(t.pre.override)}" placeholder="optional"></div>
    <div class="card"><h2>Athlete data</h2>
    <label>Hydration (1–10)</label><input type="number" min="1" max="10" data-t="pre.hydration" value="${esc(t.pre.hydration)}">
    <div class="grid2"><div>${yn('caffeine', 'Caffeine')}</div><div>${f('caffeineAmt', 'How much / hrs prior', 'text')}</div></div>
    ${f('bp', 'Pre-test BP', 'text')}
    <div class="grid2"><div>${yn('exercise', 'Exercise before')}</div><div>${f('exerciseDetail', 'Duration / intensity / hrs prior', 'text')}</div></div>
    <div class="grid2"><div>${yn('fasting', 'Fasting')}</div><div>${f('fastingHrs', 'How long', 'text')}</div></div>
    <label>Height (in) / weight (lb) today</label><div class="grid2"><input type="number" data-t="pre.heightIn" placeholder="${esc(p.heightIn)}" value="${esc(t.pre.heightIn)}"><input type="number" data-t="pre.weightLb" placeholder="${esc(p.weightLb)}" value="${esc(t.pre.weightLb)}"></div>
    <label>Test notes</label><textarea data-t="notes">${esc(t.notes)}</textarea></div>
    <button class="pri big" data-act="step" data-s="proto">Next ›</button>`;
  }
  const chkHtml = chk => chk.map(c => `<span class="pill ${c.status}">${c.status === 'ok' ? '✔' : c.status === 'high' ? '⚠' : '…'} ${c.label} ${c.value === '' || c.value == null ? '?' : c.value} (&lt;${c.limit})</span>`).join(' ');

  function protoView(t) {
    const P = t.protocol, run = P.mode === 'run';
    const f = (k, lbl, step = '') => `<div><label>${lbl}</label><input type="number" ${step} data-t="protocol.${k}" value="${P[k]}"></div>`;
    const stages = A.makeStages(P);
    return `<h1>🛠 Protocol</h1><div class="card"><label>Preset</label><select data-act="preset">${Object.values(A.PROTOCOLS).map(x => `<option value="${x.id}" ${x.id === P.id ? 'selected' : ''}>${x.name}</option>`).join('')}</select>
    <p class="muted">Presets are starting points. Change anything for this test.</p>
    <div class="grid2">${run ? f('startSpeed', 'Start speed (mph)', 'step="0.1"') + f('speedStep', 'Speed step (mph)', 'step="0.1"') + f('incline', 'Incline %') + f('inclineStep', 'Incline step %') : f('startWatts', 'Start watts') + f('wattStep', 'Watts per stage')}
    ${f('stageSec', 'Stage length (sec)')}${f('stageCount', 'Number of stages')}</div>
    <label><input type="checkbox" style="width:auto" data-t="protocol.manual" ${P.manual ? 'checked' : ''}> Manual stage advance (spin bike)</label>
    <label><input type="checkbox" style="width:auto" data-t="protocol.lactate" ${P.lactate ? 'checked' : ''}> Lactate sampling each stage</label>
    <h3>⏲ Within each stage (seconds)</h3><div class="grid2">${[['hr1Sec', '❤️ HR1', evTimes(P).hr1], ['rpeSec', '🟧 RPE', evTimes(P).rpe]].concat(P.lactate ? [['lacSec', '🟪 Lactate', evTimes(P).lac]] : []).concat([['hr2Sec', '❤️ HR2', evTimes(P).hr2]]).map(([k, l, d]) => `<div><label>${l} at</label><input type="number" data-t="protocol.${k}" value="${esc(P[k])}" placeholder="${d}"></div>`).join('')}</div>
    <p class="muted">➕ If the test goes past the last stage, new stages are added automatically with the same step and timing.</p>
    <p class="muted">HR1 and HR2 are taken automatically from live heart rate. RPE and lactate get a beep and a coloured prompt.</p></div>
    <div class="card"><table><tr><th>#</th><th>Time</th><th>${run ? 'Speed' : 'Watts'}</th>${run ? '<th>Incline</th>' : ''}</tr>${stages.map(s => `<tr><td>${s.n}</td><td>${A.fmtTime(s.startSec)}–${A.fmtTime(s.endSec)}</td><td>${run ? s.speed : s.watts}</td>${run ? `<td>${s.incline}%</td>` : ''}</tr>`).join('')}</table></div>
    <button class="pri big" data-act="step" data-s="run">Next ›</button>`;
  }

  // ----- run clock -----
  const elapsed = t => !t.run ? 0 : (t.run.acc || 0) + (t.run.startedAt ? Math.max(0, now() - t.run.startedAt) / 1000 * (t.run.f || 1) : 0);
  // Stages never run out: past the planned count the protocol keeps adding stages with the same step.
  function stageCountFor(t) {
    const logged = Object.keys(t.log || {}).filter(k => { const l = t.log[k]; return l && Object.values(l).some(v => v !== '' && v != null); }).map(Number);
    return Math.max(+t.protocol.stageCount || 1, (t.run && t.run.maxStage) || 0, ...logged, 1);
  }
  const allStages = t => A.makeStages({ ...t.protocol, stageCount: stageCountFor(t) });
  function stageOf(t, el) {
    const P = t.protocol;
    const i = Math.max(0, P.manual ? ((t.run && t.run.manualIdx) || 0) : Math.floor(el / P.stageSec));
    if (t.run && i + 1 > (t.run.maxStage || 0)) t.run.maxStage = i + 1;
    const ss = A.makeStages({ ...P, stageCount: Math.max(stageCountFor(t), i + 1) });
    return { s: ss[i], i, rem: P.manual ? null : Math.max(0, ss[i].endSec - el), ss };
  }
  function runView(t) {
    const P = t.protocol, run = P.mode === 'run', r = t.run, el = elapsed(t), { s, i, ss } = stageOf(t, el), running = r && r.startedAt;
    const ln = logN && logN <= ss.length ? logN : s.n, lg = t.log[ln] || {};
    return `<h1>⏱ Run test</h1><div class="card"><div class="big-clock" id="clk">${A.fmtTime(el)}</div>
    <div class="stagebox"><div class="muted">STAGE <span id="stn">${s.n}</span> / ${Math.max(+P.stageCount, s.n)}${s.n > +P.stageCount ? ' <span class="pill" style="background:#a855f7;color:#fff">➕ extra stage</span>' : ''}</div><div class="v" id="stv">${run ? s.speed + ' mph' : s.watts + ' W'}</div><div class="muted" id="stx">${run ? 'incline ' + s.incline + '%' : ''}${P.manual ? ' · manual' : ''}</div><div class="bar" style="margin-top:8px"><i id="stb" style="width:0%"></i></div><div class="muted" id="strem" style="margin-top:4px"></div></div>
    <div class="row">${!r || (!running && !r.done) ? `<button class="pri grow big" data-act="runStart">${r && r.acc ? '▶️ Resume' : '▶️ Start'}</button>` : ''}${running ? '<button class="grow big" data-act="runPause">⏸ Pause</button>' : ''}${P.manual && r && !r.done ? '<button class="pri grow big" data-act="runNext">⏭ Next stage</button>' : ''}</div>
    ${r && !r.done ? '<button class="bad" style="margin-top:8px;width:100%" data-act="runStop">⏹ End test</button>' : ''}
    ${r && r.done ? '<p class="muted">Test ended. When the 📡 light says done, import the recording in 📥 (or add the KORR file).</p>' : ''}</div>
    <div id="cue" class="hide"></div>
    ${SRV.on ? liveCardHtml() : '<div class="card muted">📡 Live data needs the computer program (open the app from the computer address).</div>'}
    <div class="card" style="${ln !== s.n ? 'border-color:#f59e0b' : ''}"><div class="row"><h2 class="grow">Stage ${ln} log${ln !== s.n ? ' (earlier stage)' : ''}</h2>${ln !== s.n ? '<button class="sm" data-act="pickStage" data-n="0">↩ current</button>' : ''}</div><div class="grid2"><div><label>❤️ HR1 @ ${A.fmtTime(evTimes(P).hr1)} (auto)</label><input type="number" data-lg="${ln}.hr1" value="${esc(lg.hr1)}"></div><div><label>❤️ HR2 @ ${A.fmtTime(evTimes(P).hr2)} (auto)</label><input type="number" data-lg="${ln}.hr2" value="${esc(lg.hr2 ?? lg.hr)}"></div><div><label>🟧 RPE @ ${A.fmtTime(evTimes(P).rpe)}</label><input type="number" data-lg="${ln}.rpe" value="${esc(lg.rpe)}"></div>${P.lactate ? `<div><label>🟪 Lactate @ ${A.fmtTime(evTimes(P).lac)}</label><input type="number" step="0.1" data-lg="${ln}.lactate" value="${esc(lg.lactate)}"></div>` : ''}</div></div>
    <div class="card"><h2>All stages</h2><table><tr><th>#</th><th>${run ? 'mph' : 'W'}</th><th>HR1</th><th>HR2</th><th>RPE</th>${P.lactate ? '<th>Lac</th>' : ''}</tr>${ss.map(x => { const l = t.log[x.n] || {}; return `<tr style="${x.n === s.n ? 'background:#10332f' : (x.n === ln ? 'background:#3d3210' : '')}"><td>${x.n}${x.n > +P.stageCount ? ' ➕' : ''}</td><td>${run ? x.speed : x.watts}</td><td data-cell="${x.n}.hr1">${esc(l.hr1)}</td><td data-cell="${x.n}.hr2">${esc(l.hr2 ?? l.hr)}</td><td data-cell="${x.n}.rpe">${esc(l.rpe)}</td>${P.lactate ? `<td data-cell="${x.n}.lactate">${esc(l.lactate)}</td>` : ''}</tr>`; }).join('')}</table>
    <p class="muted">Tap a stage number to log it after the fact.</p><div class="row">${ss.map(x => `<button class="sm" data-act="pickStage" data-n="${x.n}">${x.n}</button>`).join('')}</div></div>
`;
  }
  let lastStage = null, logN = null;
  function startTick() { clearInterval(timer); lastStage = null; timer = setInterval(tick, 250); tick(); if (SRV.on) { liveBuf = []; liveSeq = 0; pollLive(); liveTimer = setInterval(pollLive, 1000); } }
  const LIVE = [['hr', '❤️', 'HR', 'bpm', '#ef4444', 0], ['vo2kg', '🫁', 'VO2', 'mL/kg/min', '#2dd4bf', 1], ['rer', '⚖️', 'RER', '', '#f59e0b', 2], ['ve', '🌬️', 'VE', 'L/min', '#3b82f6', 1]];
  function liveCardHtml() {
    return `<div class="card" id="liveCard"><div class="row"><h2 class="grow">📡 Live <span id="liveSrc" class="muted"></span></h2><span id="liveLight" class="pill missing">● waiting</span></div>
      <div class="grid2">${LIVE.map(([k, i, l, u, c]) => `<div class="stat" style="border:2px solid ${c}"><span>${i} ${l}</span><b id="lv_${k}" style="color:${c}">–</b><span>${u}</span></div>`).join('')}</div>
      <div class="muted" id="liveInfo" style="margin-top:6px"></div><canvas id="liveChart" height="150"></canvas></div>`;
  }
  async function pollLive() {
    if (!SRV.on || !$('#liveCard')) return;
    let j; try { j = await (await api('/api/live?since=' + liveSeq)).json(); } catch (e) { return; }
    if (j.samples && j.samples.length) { liveBuf = liveBuf.concat(j.samples).slice(-1500); liveSeq = j.samples[j.samples.length - 1].seq; liveAt = Date.now(); }
    const st0 = j.strap; if (st0 && st0.hr != null && st0.age != null && st0.age < 5) { strapBuf.push({ hr: st0.hr, at: Date.now() }); strapBuf = strapBuf.slice(-30); liveAt = Date.now(); }
    const L = j.latest, light = $('#liveLight'); if (!light) return;
    const st = j.phase === 'idle' ? ['missing', '● no data'] : j.paused ? ['missing', '❚❚ paused'] : j.phase === 'done' ? ['ok', '✔ done'] : j.phase === 'recovery' ? ['ok', '● recovery'] : ['ok', '● live'];
    light.className = 'pill ' + st[0]; light.textContent = st[1];
    $('#liveSrc').textContent = j.source === 'simulator' ? '(🧪 simulator)' : j.source === 'replay' ? '(🎬 replay)' : '';
    LIVE.forEach(([k, , , , , d]) => { const e = $('#lv_' + k); if (e) e.textContent = L && L[k] != null ? (+L[k]).toFixed(d) : '–'; });
    const sf = strapFresh(); if (sf.length && !(j.running && j.source !== 'cardiocoach')) { $('#lv_hr').textContent = sf[sf.length - 1].hr; light.className = 'pill ok'; light.textContent = '❤️ strap ' + (st0.name || ''); }
    $('#liveInfo').textContent = L ? `${A.fmtTime(L.t)} · stage ${L.stage} · ${L.watts ? L.watts + ' W' : L.speed + ' mph'} · ${j.rows} rows recorded` : 'Turn on the simulator in ⚙️ Settings, or connect the CardioCoach (coming next).';
    if (!window.Chart) return;
    const el = $('#liveChart'); if (!el) return;
    const lab = liveBuf.map(s => A.fmtTime(s.t)), d1 = liveBuf.map(s => s.vo2kg), d2 = liveBuf.map(s => s.hr), d3 = liveBuf.map(s => s.vco2kg);
    if (!liveChart) {
      liveChart = new Chart(el, { type: 'line', data: { labels: lab, datasets: [{ label: 'VO2', data: d1, borderColor: '#2dd4bf', pointRadius: 0, borderWidth: 2, yAxisID: 'y' }, { label: 'VCO2', data: d3, borderColor: '#a855f7', pointRadius: 0, borderWidth: 2, yAxisID: 'y' }, { label: 'HR', data: d2, borderColor: '#ef4444', pointRadius: 0, borderWidth: 2, yAxisID: 'y1' }] },
        options: { animation: false, responsive: true, plugins: { legend: { labels: { color: '#e9f0f7' } } }, scales: { x: { ticks: { color: '#8fa3b8', maxTicksLimit: 6 } }, y: { ticks: { color: '#2dd4bf' } }, y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#ef4444' } } } } });
      charts.push(liveChart);
    } else { liveChart.data.labels = lab; liveChart.data.datasets[0].data = d1; liveChart.data.datasets[1].data = d3; liveChart.data.datasets[2].data = d2; liveChart.update('none'); }
  }
  const simOn = () => SRV.on && S.settings.sim && S.settings.sim.on;
  // ---- 1-minute resting reading: lowest 5-s HR and average VO2 of the last 30 s fill the pre-test boxes ----
  let rest = null, restTimer = null;
  function restCardHtml() {
    const on = rest && rest.tid === view.id;
    return `<div class="card" style="border:2px solid #2dd4bf"><h2>🫁 Resting reading (1 min)</h2>
      <p class="muted">Client sits still on the mask while the machine settles. Fills in resting HR (lowest) and resting VO2 for you. Lactate you type below.</p>
      ${on ? '' : `<button class="pri big" data-act="restStart">▶️ Start resting reading</button>`}
      <div id="restLive" class="${on ? '' : 'hide'}"><div class="bar" style="height:16px;margin:8px 0"><i id="restProg" style="width:0%"></i></div>
      <div class="grid2"><div class="stat" style="border:2px solid #ef4444"><span>❤️ HR now</span><b id="restHr" style="color:#ef4444">–</b><span id="restHrMin">lowest –</span></div>
      <div class="stat" style="border:2px solid #2dd4bf"><span>🫁 VO2 now</span><b id="restVo2" style="color:#2dd4bf">–</b><span id="restSec">0 / 60 s</span></div></div></div></div>`;
  }
  function restStart(t) {
    if (!simOn()) return toast('Turn on the 🧪 Simulator in Settings (live CardioCoach comes after decoding)');
    const p = profile(t.profileId) || {}, sim = S.settings.sim;
    rest = { tid: t.id, seq: 0, samples: [] }; render();
    api('/api/sim/rest', { method: 'POST', body: JSON.stringify({ factor: sim.factor, profile: { age: ageOf(p.dob), weightKg: (+(t.pre.weightLb || p.weightLb) || 180) * 0.4536, sex: p.sex, vo2max: sim.vo2max, hrrest: sim.hrrest } }) })
      .then(() => { clearInterval(restTimer); restTimer = setInterval(restPoll, 1000); })
      .catch(() => { rest = null; toast('Computer not reachable'); render(); });
  }
  const minRolling = (arr, n) => { let best = Infinity; for (let i = 0; i + n <= arr.length; i++) { const m = arr.slice(i, i + n).reduce((a, b) => a + b, 0) / n; if (m < best) best = m; } return best === Infinity ? null : best; };
  async function restPoll() {
    if (!rest) return clearInterval(restTimer);
    let j; try { j = await (await api('/api/live?since=' + rest.seq)).json(); } catch (e) { return; }
    const ns = (j.samples || []).filter(x => x.phase === 'rest');
    if (j.samples && j.samples.length) rest.seq = j.samples[j.samples.length - 1].seq;
    rest.samples = rest.samples.concat(ns);
    const S0 = rest.samples; if (!S0.length) return;
    const span = S0[S0.length - 1].t - S0[0].t + 1, hrs = S0.map(x => x.hr), lowest = minRolling(hrs, Math.min(5, hrs.length));
    const set = (id, v) => { const e = $(id); if (e) e.textContent = v; };
    set('#restHr', S0[S0.length - 1].hr); set('#restVo2', (+S0[S0.length - 1].vo2kg).toFixed(1)); set('#restHrMin', 'lowest ' + Math.round(lowest)); set('#restSec', Math.min(60, Math.round(span)) + ' / 60 s');
    const pr = $('#restProg'); if (pr) pr.style.width = Math.min(100, span / 60 * 100) + '%';
    if (span >= 60) {
      clearInterval(restTimer);
      const t = test(rest.tid), last = S0.slice(-30);
      if (t) { t.pre.restHr = Math.round(lowest); t.pre.restVo2 = Math.round(last.reduce((a, x) => a + x.vo2kg, 0) / last.length * 10) / 10; t.pre.restSource = '🧪 simulator ' + new Date().toLocaleTimeString(); save(); }
      rest = null; beep(); toast('Resting reading done ✔'); render();
    }
  }
  function simStart(t) {
    const p = profile(t.profileId) || {}, sim = S.settings.sim;
    return api('/api/sim/start', { method: 'POST', body: JSON.stringify({ protocol: t.protocol, factor: sim.factor, profile: { age: ageOf(p.dob), weightKg: (+(t.pre.weightLb || p.weightLb) || 180) * 0.4536, sex: p.sex, vo2max: sim.vo2max, hrrest: +t.pre.restHr || sim.hrrest } }) }).catch(() => toast('Simulator not reachable'));
  }
  // ---- Stage events: HR1/HR2 captured automatically from live HR; RPE and lactate prompted ----
  function evTimes(P) {
    const sec = +P.stageSec || 120;
    return { hr1: +P.hr1Sec || 60, rpe: +P.rpeSec || (sec <= 120 ? 75 : 90), lac: P.lactate ? (+P.lacSec || 90) : null, hr2: +P.hr2Sec || sec };
  }
  // ---- Bluetooth heart rate strap (Polar H10 etc.). Must be connected from the laptop (localhost = secure page). ----
  let strapDev = null, strapSent = 0, strapBuf = [];
  async function strapConnect() {
    if (!navigator.bluetooth || !window.isSecureContext) return toast('Connect the strap from the laptop: open http://localhost:8765 in Chrome there');
    try {
      const dev = await navigator.bluetooth.requestDevice({ filters: [{ services: ['heart_rate'] }] });
      const ch = await (await (await dev.gatt.connect()).getPrimaryService('heart_rate')).getCharacteristic('heart_rate_measurement');
      await ch.startNotifications();
      ch.addEventListener('characteristicvaluechanged', e => {
        const v = e.target.value, hr = v.getUint8(0) & 1 ? v.getUint16(1, true) : v.getUint8(1);
        const el = $('#strapHr'); if (el) el.textContent = hr;
        if (Date.now() - strapSent > 900) { strapSent = Date.now(); api('/api/hr', { method: 'POST', body: JSON.stringify({ hr, name: dev.name }) }).catch(() => { }); }
      });
      dev.addEventListener('gattserverdisconnected', () => { strapDev = null; toast('❤️ Strap disconnected'); render(); });
      strapDev = dev; toast('❤️ Connected: ' + dev.name); render();
    } catch (e) { toast('Not connected: ' + e.message); }
  }
  const strapFresh = () => strapBuf.filter(x => Date.now() - x.at < 6000);
  const liveHr = () => { const sb = strapFresh().slice(-5); if (sb.length) return Math.round(sb.reduce((a, x) => a + x.hr, 0) / sb.length);
    return liveHrSim(); };
  const liveHrSim = () => { const fresh = liveBuf.filter(x => x.phase === 'test').slice(-5); return fresh.length && Date.now() - liveAt < 5000 ? Math.round(fresh.reduce((a, x) => a + x.hr, 0) / fresh.length) : null; };
  let liveAt = 0, cue = null;
  function stageEvents(t, el, s) {
    if (!t.run || !t.run.startedAt) return;
    const P = t.protocol, E = evTimes(P), rel = P.manual ? el - (t.run.manualStartEl || 0) : el - s.startSec;
    t.run.fired = t.run.fired || {}; const F = t.run.fired, n = s.n, L = (t.log[n] = t.log[n] || {});
    const once = k => { if (F[n + k]) return false; F[n + k] = 1; return true; };
    if (rel >= E.hr1 && once('hr1')) grabHr(t, n, 'hr1');
    if (rel >= E.rpe && once('rpe')) showCue(t, n, 'rpe');
    if (E.lac != null && rel >= E.lac && once('lac')) showCue(t, n, 'lactate');
    if (rel >= E.hr2 - 1 && E.hr2 < (+P.stageSec || 120) && once('hr2')) grabHr(t, n, 'hr2');  // HR2 set earlier than stage end
  }
  function grabHr(t, n, k) {
    const L = (t.log[n] = t.log[n] || {}), hr = liveHr();
    if (L[k] !== '' && L[k] != null) return updateLogUi(t, n);  // someone already typed it (laptop or phone): keep theirs
    if (hr != null) { L[k] = hr; L.auto = { ...L.auto, [k]: 1 }; toast(`❤️ ${k === 'hr1' ? 'HR1' : 'HR2'} stage ${n}: ${hr}`); } else showCue(t, n, k);
    save(); updateLogUi(t, n);
  }
  // HR2 at the end of a stage is taken the moment the stage changes (or the test ends), so it can't be skipped.
  function closeStage(t, n) { t.run.fired = t.run.fired || {}; if (!t.run.fired[n + 'hr2']) { t.run.fired[n + 'hr2'] = 1; grabHr(t, n, 'hr2'); } }
  const CUE = { rpe: ['🟧 RPE now', '#f59e0b', 'RPE'], lactate: ['🟪 Lactate now', '#a855f7', 'mmol/L'], hr1: ['❤️ Enter HR1', '#ef4444', 'bpm'], hr2: ['❤️ Enter HR2', '#ef4444', 'bpm'] };
  function showCue(t, n, k) {
    cue = { tid: t.id, n, k, v: '' }; beep(); setTimeout(beep, 250); if (navigator.vibrate) navigator.vibrate([200, 80, 200, 80, 200]);
    paintCue();
  }
  function paintCue() {
    const box = $('#cue'); if (!box) return;
    if (cue) { const L = ((test(cue.tid) || {}).log || {})[cue.n] || {}; if (L[cue.k] !== '' && L[cue.k] != null) cue = null; }  // answered on the other device
    if (!cue || cue.tid !== view.id) { box.className = 'hide'; box.innerHTML = ''; return; }
    const [title, color, unit] = CUE[cue.k];
    box.className = ''; box.innerHTML = `<div class="card" style="background:${color};color:#0b121a;border:none"><div class="row"><b class="grow" style="font-size:22px">${title} · stage ${cue.n}</b><button class="sm" data-act="cueClose">✕</button></div>
      <div class="row" style="margin-top:8px"><input id="cueIn" type="number" inputmode="decimal" step="0.1" placeholder="${unit}" value="${esc(cue.v)}" style="font-size:26px;text-align:center" class="grow"><button class="pri" data-act="cueSave" style="background:#0b121a;color:#fff;border-color:#0b121a">Save</button></div></div>`;
  }
  function updateLogUi(t, n) {
    const L = t.log[n] || {};
    ['hr1', 'hr2', 'rpe', 'lactate'].forEach(k => { const e = document.querySelector(`[data-lg="${n}.${k}"]`); if (e && document.activeElement !== e) e.value = L[k] ?? ''; const c = document.querySelector(`[data-cell="${n}.${k}"]`); if (c) c.textContent = L[k] ?? ''; });
  }
  function tick() {
    const t = test(view.id); if (!t || view.name !== 'test' || step !== 'run') return;
    const el = elapsed(t), { s, rem } = stageOf(t, el), c = $('#clk'); if (!c) return;
    c.textContent = A.fmtTime(el);
    const P = t.protocol, run = P.mode === 'run';
    $('#stn').textContent = s.n; $('#stv').textContent = run ? s.speed + ' mph' : s.watts + ' W';
    if ($('#stx')) $('#stx').textContent = (run ? 'incline ' + s.incline + '%' : '') + (P.manual ? ' · manual' : '');
    if (rem != null) { $('#stb').style.width = (100 - rem / P.stageSec * 100) + '%'; $('#strem').textContent = rem <= 10 && t.run.startedAt ? 'next stage in ' + Math.ceil(rem) + ' s' : A.fmtTime(rem) + ' left'; }
    stageEvents(t, el, s);
    if (lastStage != null && lastStage !== s.n && t.run && t.run.startedAt) { closeStage(t, lastStage); beep(); if (navigator.vibrate) navigator.vibrate([300, 100, 300]);
      const ae = document.activeElement; if (ae && ae.dataset && ae.dataset.lg && logN == null) logN = +ae.dataset.lg.split('.')[0];  // still typing for the stage that just ended: stay on it
      render(); return; }
    lastStage = s.n;
    if (!P.manual && t.run && t.run.startedAt && el >= P.stageSec * P.stageCount) { /* hold final stage; Bobby ends the test */ }
  }
  function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 880; g.gain.value = 0.2; o.start(); setTimeout(() => { o.stop(); c.close(); }, 350); } catch (e) { } }

  // ----- data import / clean -----
  function dataView(t) {
    const fromPc = SRV.on ? `<div class="card"><h2>📡 Live / 🧪 simulator recording</h2><p class="muted">Uses the recording made during this test (15-second rows, same as a KORR export).</p><button class="pri" data-act="simImport">Use the recording</button></div><div class="card"><h2>🖥️ From the computer</h2><div id="korrList" class="muted">Loading…</div></div>` : '';
    if (!t.rows) return `<h1>📥 KORR data</h1>${fromPc}<div class="card"><p>Or choose a CSV file on this device.</p><input type="file" id="csvFile" accept=".csv,text/csv"><p class="muted">Row 1 names, row 2 units, one row about every 15 s.</p></div>`;
    const ph = A.splitPhases(t.rows), cl = A.cleanRows(t.rows, Object.assign({ dropZeroRows: false }, t.clean)), last = t.rows[t.rows.length - 1].t;
    return `<h1>📥 KORR data</h1><div class="card">${t.source ? `<div class="muted">📄 ${esc(t.source)}</div>` : ''}${t.speedFromProtocol ? '<div class="muted">🏃 Speed filled in from the protocol (this KORR export has no speed column)</div>' : ''}<b>${t.rows.length} rows</b> · ${A.fmtTime(last)} total · peak at ${A.fmtTime(t.rows[ph.peakIndex].t)} · ${ph.recovery.length} recovery rows
    <div class="row" style="margin-top:8px"><button class="sm" data-act="fillHr">❤️ Fill HR1/HR2</button><button class="sm" data-act="swapCsv">Replace file</button><button class="sm bad" data-act="dropCsv">Remove</button></div><input type="file" id="csvFile" accept=".csv,text/csv" class="hide"></div>
    ${SRV.on ? `<div class="card"><div class="row"><h2 class="grow">🎬 Replay this test</h2>${replayTid === t.id ? '<button class="sm bad" data-act="replayStop">■ Stop</button>' : ''}</div>
      <div class="row">${[1, 10, 20].map(f => `<button class="${f === 10 ? 'pri ' : ''}grow" data-act="replay" data-f="${f}">▶️ ${f}×</button>`).join('')}</div>
      <p class="muted">Plays the recorded data back like a live test. Nothing in the test is changed.</p></div>${replayTid === t.id ? liveCardHtml() : ''}` : ''}
    <div class="card"><h2>🧹 Clean-up</h2><p class="muted">Trim the warm-up and the cool-down so the report shows only the test. Rules from Kristen's checklist will be added here.</p>
    <div class="grid2"><div><label>Trim start (sec)</label><input type="number" data-t="clean.trimStart" value="${t.clean.trimStart || 0}"></div><div><label>Trim end after (sec)</label><input type="number" data-t="clean.trimEnd" value="${t.clean.trimEnd ?? ''}" placeholder="none"></div></div>
    <div class="row" style="margin-top:8px"><button class="sm" data-act="trimPeak">✂️ Auto: end at peak</button><button class="sm" data-act="trimReset">↺ Reset</button></div>
    ${cl.notes.map(n => `<div class="muted">• ${esc(n)}</div>`).join('')}</div>
    <div class="card"><h2>Rows</h2><div style="overflow-x:auto;max-height:340px"><table><tr><th></th><th>Time</th><th>HR</th><th>Spd</th><th>VO2</th><th>RER</th></tr>${t.rows.map(r => { const x = (t.clean.exclude || []).includes(r.t), gone = !cl.rows.includes(r) && !x; return `<tr style="${x || gone ? 'opacity:.35;text-decoration:line-through' : ''}"><td><input type="checkbox" style="width:auto" data-ex="${r.t}" ${x ? 'checked' : ''}></td><td>${A.fmtTime(r.t)}</td><td>${fix(r.hr, 0)}</td><td>${fix(r.speed)}</td><td>${fix(r.vo2kg)}</td><td>${fix(r.rer, 2)}</td></tr>`; }).join('')}</table></div><p class="muted">Tick a row to exclude it.</p></div>
    ${fromPc ? fromPc.replace('From the computer', 'Replace from the computer') : ''}
    <button class="pri big" data-act="step" data-s="report">View report ›</button>`;
  }

  // ---------- RMR test (the Ring look, picked Dec 24, 2026). Measuring rules live in rmr.js ----------
  const RC = { wait: '#8fa3b8', settling: '#38a3ff', measuring: '#ffc02e', check: '#ff8a3d', done: '#25c26e', steady: '#25c26e', repeat: '#ff4d4d' };
  const RICON = { heart: ['#ff5a6a', 'M0 8C-14 -2 -10 -13 -4 -11C-1.5 -10.5 0 -7.5 0 -7C0 -7.5 1.5 -10.5 4 -11C10 -13 14 -2 0 8Z'], drop: ['#2dd4bf', 'M0 -12C5 -5 8 -1 8 3A8 8 0 0 1 -8 3C-8 -1 -5 -5 0 -12Z'], flame: ['#ffb020', 'M1 -13C2 -7 9 -4 9 3A9 9 0 0 1 -9 3C-9 -1 -6 -3 -5 -7C-3 -5 -2 -4 -1.5 -3C0 -6 1 -9 1 -13Z'], wind: ['#5aa9ff', 'M-10 -4H3a4 4 0 1 0 -4 -4M-10 2H7a4 4 0 1 1 -4 4'] };
  // s: { k, t, fill 0-1, word, note, big?, unit?, left?, mode, tiles? }
  function ringSvg(s) {
    const c = RC[s.k], R0 = 96, L = 2 * Math.PI * R0, cx = 150, cy = 172;
    const T = (x, y, tx, size, f, w = 800, a = 'middle') => `<text x="${x}" y="${y}" font-size="${size}" fill="${f}" font-weight="${w}" text-anchor="${a}">${esc(tx)}</text>`;
    const at = (y, k, body) => `<g transform="translate(${cx} ${y}) scale(${k})" stroke="${c}" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round">${body}</g>`;
    const pic = { settling: `<path transform="translate(${cx} ${cy - 42}) scale(1.5)" d="M4 -11A11 11 0 1 0 11 5A9 9 0 0 1 4 -11Z" fill="${c}"/>`, measuring: at(cy - 42, 1.5, '<path d="M-14 2L-9 -9L-3 10L3 -10L8 7L14 -2"/>'), check: at(cy - 42, 1.4, '<path d="M0 -12L13 11H-13Z"/><path d="M0 -3V3M0 7V7.2"/>'), done: at(cy - 38, 1.9, '<path d="M-10 0L-3 8L11 -8" stroke-width="5"/>'), repeat: at(cy - 40, 1.6, `<path d="M7 -7.5A10 10 0 1 0 10.2 1"/><path d="M13 -13.5L11.5 -2.5L1.5 -6.5Z" fill="${c}" stroke="none"/>`), wait: at(cy - 42, 1.5, '<path d="M-6 -9L9 0L-6 9Z"/>') };
    pic.steady = pic.done;
    const f = Math.max(0, Math.min(1, s.fill || 0)), full = s.mode === 'full';
    let i = `<rect x="14" y="14" width="${full ? 92 : 82}" height="30" rx="15" fill="#1f2c3a"/>` + (full ? '<g fill="#a78bfa"><rect x="26" y="29" width="4" height="7"/><rect x="32" y="25" width="4" height="11"/><rect x="38" y="21" width="4" height="15"/></g>' + T(72, 34, 'Full 20', 14, '#a78bfa', 700) : '<path transform="translate(32 29) scale(.8)" d="M2 -11L-7 2H-1L-3 11L7 -3H1Z" fill="#2dd4bf"/>' + T(63, 34, 'Quick', 14, '#2dd4bf', 700)) + (s.left ? T(286, 34, s.left, 14, '#8fa3b8', 600, 'end') : '');
    i += `<circle cx="${cx}" cy="${cy}" r="${R0}" fill="none" stroke="#1f2c3a" stroke-width="22"/>` + (f > 0.004 ? `<circle cx="${cx}" cy="${cy}" r="${R0}" fill="none" stroke="${c}" stroke-width="22" ${f >= 1 ? '' : `stroke-linecap="round" stroke-dasharray="${(L * f).toFixed(1)} ${L.toFixed(1)}"`} transform="rotate(-90 ${cx} ${cy})"/>` : '') + pic[s.k];
    i += s.big ? T(cx, cy + 28, s.big, 44, '#fff') + T(cx, cy + 52, s.unit, 15, '#8fa3b8', 600) : T(cx, cy + 28, A.fmtTime(s.t), 50, '#fff');
    i += T(cx, 322, s.word, 28, c) + T(cx, 346, s.note, 15, '#b9c7d6', 500);
    if (s.tiles) [['heart', s.tiles.hr, 0, 'heart'], ['drop', s.tiles.vo2, 0, 'oxygen'], ['wind', s.tiles.rr, 0, 'breaths'], ['flame', s.tiles.rer, 2, 'fuel (RER)']].forEach(([ic, v, d, n], k) => {
      const x = 12 + (k % 2) * 142, y = 366 + Math.floor(k / 2) * 80, col = RICON[ic][0], line = ic === 'wind';
      i += `<rect x="${x}" y="${y}" width="134" height="72" rx="16" fill="#18222e" stroke="${col}" stroke-width="2.5"/><path transform="translate(${x + 28} ${y + 37}) scale(1.45)" d="${RICON[ic][1]}" ${line ? `fill="none" stroke="${col}" stroke-width="3" stroke-linecap="round"` : `fill="${col}"`}/>` + T(x + 86, y + 41, v == null || isNaN(v) ? '–' : (+v).toFixed(d), 26, '#fff') + T(x + 86, y + 59, n, 12, '#8fa3b8', 600);
    });
    return `<svg viewBox="0 0 300 ${s.tiles ? 526 : 360}" role="img" aria-label="${esc(s.word + ', ' + s.note)}" style="display:block;width:100%;max-width:420px;margin:0 auto;font-family:inherit">${i}</svg>`;
  }
  const rmrPerson = (t, p) => ({ weightKg: (+(t.pre.weightLb || p.weightLb) || 0) * 0.4536, heightCm: (+(t.pre.heightIn || p.heightIn) || 0) * 2.54, age: ageOf(p.dob, t.date), sex: p.sex });
  const rmrVerdict = (t, p) => M.verdict(t.rows || [], { pre: t.checks || {}, person: rmrPerson(t, p) });
  let rmrLast = { id: null, rows: [], live: false, latest: null, seen: false };
  // What the ring says right now
  function rmrState(t, p) {
    const mode = t.protocol.rmr, r = t.run, base = { mode };
    if (r && r.done) {
      const el = r.acc || 0;
      if (!t.rows) return { ...base, k: 'wait', t: el, fill: 0, word: 'Test ended', note: "load KORR's file on the 📄 page" };
      const v = rmrVerdict(t, p), last = t.rows[t.rows.length - 1].t, w = v.window, tiles = w ? { hr: w.hr, vo2: w.vo2, rr: w.rr, rer: w.rer } : {};
      return v.ok ? { ...base, k: 'done', t: last, fill: 1, big: v.kcal.toLocaleString('en-US'), unit: 'kcal a day', word: 'Done', note: 'stop the test now', left: A.fmtTime(last), tiles } : { ...base, k: 'repeat', t: last, fill: 1, word: 'Repeat test', note: rmrWhy(v), tiles };
    }
    if (!r || !r.startedAt) return { ...base, k: 'wait', t: 0, fill: 0, word: 'Ready', note: mode === 'full' ? 'runs the full 20 minutes' : 'stops by itself, 10 min at the soonest', tiles: {} };
    const L = rmrLast, lt = L.latest, el = L.live ? lt.t : elapsed(t), left = A.fmtTime(Math.max(0, 1200 - el)) + ' left';
    const tiles = L.live ? { hr: lt.hr, vo2: L.rows.length ? L.rows[L.rows.length - 1].vo2 : lt.vo2, rr: lt.rr, rer: lt.rer } : { hr: liveHr() };
    if (el < 300) return { ...base, k: 'settling', t: el, fill: el / 300, word: 'Settling in', note: 'counts from 5:00', left, tiles };
    if (!L.live) return { ...base, k: 'wait', t: el, fill: Math.min(1, el / (mode === 'full' ? 1200 : 600)), word: 'Timer only', note: 'breathing shows in KORR, not here yet', left, tiles };
    const v = M.live(L.rows, mode), mins = Math.floor(v.steadySec / 60), b = mode === 'full' ? M.best(L.rows) : null;
    if (b && b.cvVo2 <= 10 && b.cvVco2 <= 10) return { ...base, k: 'steady', t: el, fill: 1, word: 'Steady minutes caught', note: 'keeps going to 20:00', left, tiles };
    const why = { breathing: 'breathing looks off: check nose clip', heart: 'heart rate is climbing', rer: 'fuel number is out of range' }[v.reason];
    if (why) return { ...base, k: 'check', t: el, fill: v.steadySec / 300, word: 'Check the client', note: why, left, tiles };
    if (lt.rr != null && lt.rr < 6) return { ...base, k: 'check', t: el, fill: v.steadySec / 300, word: 'Check the client', note: 'very few breaths: check nose clip', left, tiles };
    const cv = v.now ? Math.round(Math.max(v.now.cvVo2, v.now.cvVco2)) : null;
    return { ...base, k: 'measuring', t: el, fill: v.steadySec / 300, word: mins >= 1 ? 'Getting steady' : 'Not steady yet', note: mins >= 1 ? `${mins} of 5 steady minutes` : cv ? `varies ${cv}%, needs 10%` : 'needs 5 steady minutes', left, tiles };
  }
  const rmrWhy = v => { const f = v.fails.join(' '); return /nose clip/i.test(f) ? 'the nose clip was off' : /leaking/.test(f) ? 'air was leaking' : /steady/.test(f) ? 'never got steady' : /unbroken/.test(f) ? 'ended too soon' : 'the numbers look wrong'; };
  function rmrView(t, p) {
    if (step === 'proto') step = 'pre'; if (step === 'data') step = 'report';
    const st = (k, i) => `<button data-act="step" data-s="${k}" class="${step === k ? 'on' : ''}">${i}</button>`;
    return `<div class="row noprint"><button data-act="openClient" data-id="${p.id}">‹</button><div class="grow"><b>${esc(p.name)}</b><div class="muted">${t.date} · ${esc(t.protocol.name)}</div></div></div>
    <div class="steps noprint">${st('pre', '🩺')}${st('run', '⏱')}${st('report', '📄')}</div>` + ({ pre: rmrPre, run: rmrRun, report: rmrReport }[step] || rmrPre)(t, p);
  }
  const RPIC = { noseClip: '👃', fasted: '🍽️', caffeine: '☕', nicotine: '🚬', exercise: '🏋️', rested: '😌', lying: '🛏️', room: '🌡️' };
  function rmrPre(t, p) {
    const c = t.checks || {}, m = t.protocol.rmr, lock = t.run ? 'disabled' : '';
    const pick = (k, icon, name, sub, col) => `<button data-act="rmrMode" data-m="${k}" ${lock} aria-pressed="${m === k}" style="padding:14px 8px;border-width:3px;border-color:${m === k ? col : 'var(--line)'};background:${m === k ? col + '26' : 'var(--card2)'}"><div style="font-size:34px;line-height:1.1">${icon}</div><div style="font-size:19px;color:${m === k ? col : 'inherit'}">${name}</div><div class="muted" style="font-weight:500">${sub}</div></button>`;
    const box = x => { const v = c[x.k], col = v === true ? '#25c26e' : v === false ? '#ff4d4d' : '#2a3a4c'; return `<button data-act="rmrCheck" data-k="${x.k}" style="display:flex;align-items:center;gap:8px;text-align:left;padding:10px;border-width:3px;border-color:${col};background:${v == null ? 'var(--card2)' : col + '22'}"><span style="font-size:28px">${RPIC[x.k]}</span><span class="grow" style="font-size:14px;line-height:1.25">${esc(x.label)}</span><span style="width:24px;font-size:22px;color:${col}">${v === true ? '✔' : v === false ? '✖' : ''}</span></button>`; };
    return `<h1>🫁 RMR test</h1><div class="grid2">${pick('quick', '⚡', 'Quick', 'stops when steady', '#2dd4bf')}${pick('full', '📊', 'Full 20', 'all 20 minutes', '#a78bfa')}</div>
    <div class="card"><div class="row"><h2 class="grow" style="margin:4px 0">Before you start</h2><button class="sm" data-act="rmrAll">✔ All done</button></div><p class="muted" style="margin:2px 0 8px">Tap once for ✔, twice for ✖.</p><div class="grid2">${M.CHECKS.map(box).join('')}</div>
    ${c.noseClip === false ? '<p class="warn">👃 With the nose clip off, this test always comes out as a repeat.</p>' : ''}</div>
    <div class="card"><label>Height (in) / weight (lb) today</label><div class="grid2"><input type="number" data-t="pre.heightIn" placeholder="${esc(p.heightIn)}" value="${esc(t.pre.heightIn)}"><input type="number" data-t="pre.weightLb" placeholder="${esc(p.weightLb)}" value="${esc(t.pre.weightLb)}"></div>
    <label>Notes</label><textarea data-t="notes">${esc(t.notes)}</textarea></div><button class="pri big" data-act="step" data-s="run">Next ›</button>`;
  }
  function rmrRun(t, p) {
    if (rmrLast.id !== t.id) rmrLast = { id: t.id, rows: [], live: false, latest: null, seen: false };
    const r = t.run, on = r && r.startedAt, done = r && r.done;
    return `<div id="rmrRing">${ringSvg(rmrState(t, p))}</div>
    <div style="margin-top:12px">${done ? '<button class="pri big" data-act="step" data-s="report">📄 See the result ›</button>' : on ? '<button class="bad big" data-act="rmrEnd">⏹ End test</button>' : '<button class="pri big" data-act="rmrGo">▶️ Start</button>'}</div>
    <p id="rmrSrc" class="muted" style="text-align:center;min-height:20px"></p>`;
  }
  function rmrGo(t) {
    const sim = S.settings.sim, p = profile(t.profileId) || {}, who = rmrPerson(t, p), go = () => { t.run = { acc: 0, f: simOn() ? +sim.factor || 1 : 1, startedAt: now(), sim: simOn() }; t.rows = null; t.hrLog = []; save(); render(); };
    if (!simOn()) return go();
    api('/api/sim/rmr', { method: 'POST', body: JSON.stringify({ factor: sim.factor, kind: sim.rmrKind, profile: { weightKg: who.weightKg || 80, hrrest: sim.hrrest, restVo2: (M.mifflin(who) || 1700) / M.weir(1, 0.82) } }) }).then(go).catch(() => toast('Computer not reachable'));
  }
  function rmrStart() { clearInterval(timer); timer = setInterval(rmrTick, 1000); rmrTick(); }
  const slimRows = rows => rows.map(r => ({ t: r.t, vo2: r.vo2, vco2: r.vco2, rr: r.rr, vt: r.vt, hr: r.hr || null, rer: r.rer }));
  async function rmrTick() {
    const id = view.id, t0 = test(id); if (!isRmr(t0) || view.name !== 'test' || step !== 'run') return;
    let j = null; if (SRV.on) try { j = await (await api('/api/live?since=1000000000&rows=1')).json(); } catch (e) { }
    const t = test(id), box = $('#rmrRing'); if (!t || !box || view.id !== id || step !== 'run') return;
    const st = j && j.strap; if (st && st.hr != null && st.age != null && st.age < 5) { strapBuf.push({ hr: st.hr, at: Date.now() }); strapBuf = strapBuf.slice(-30); }
    const on = t.run && t.run.startedAt;
    if (on && j && j.latest && j.latest.phase === 'rmr' && t.run.sim) { rmrLast.live = true; rmrLast.latest = j.latest; rmrLast.rows = slimRows(j.rows15 || []); rmrLast.seen = true; } else rmrLast.live = false;
    if (on && !rmrLast.live && strapDev) { const e = Math.round(elapsed(t)), h = liveHr(); t.hrLog = t.hrLog || []; const q = t.hrLog[t.hrLog.length - 1]; if (h != null && (!q || e - q[0] >= 15)) { t.hrLog.push([e, h]); save(); } }   // strap heart rate, added to KORR's file later
    const src = $('#rmrSrc'); if (src) src.textContent = !on ? '' : rmrLast.live ? '🧪 pretend test (simulator)' : 'The live CardioCoach link is not built yet. Run the test in KORR next to this timer.';
    if (on && rmrLast.live) {   // the first moment it was done, so every device stops at the same row even if it was opened late
      const R0 = rmrLast.rows; for (let i = 39; i < R0.length; i++) { const l = M.live(R0.slice(0, i + 1), t.protocol.rmr); if (l.stop) return rmrFinish(t, R0.slice(0, i + 1), l.why); }
    }
    if (on && !rmrLast.live && !t.run.sim && elapsed(t) >= 1200 && !t.run.rang) { t.run.rang = true; save(); rmrAlarm(); toast('⏱ 20 minutes'); }
    box.innerHTML = ringSvg(rmrState(t, profile(t.profileId) || {}));
  }
  function rmrAlarm() { [0, 450, 900].forEach(d => setTimeout(beep, d)); if (navigator.vibrate) navigator.vibrate([500, 150, 500, 150, 800]); }
  function rmrFinish(t, rows, why) {
    if (!t.run || t.run.done) return;
    t.run.acc = rows && rows.length && rmrLast.live ? rows[rows.length - 1].t : elapsed(t); t.run.startedAt = null; t.run.done = true; t.run.why = why;
    if (rmrLast.live && rows && rows.length) { t.rows = rows; t.source = '🧪 Simulator ' + new Date().toLocaleString(); }
    if (SRV.on && t.run.sim) api('/api/sim/stop', { method: 'POST', body: '{}' }).catch(() => { });
    save(); rmrAlarm(); render();
  }
  function rmrImport(t, rows, label) {
    if (rows.length < 5) return toast('That does not look like a KORR RMR file');
    const log = t.hrLog || []; let n = 0;
    if (log.length) rows.forEach(r => { if (r.hr) return; const b = log.reduce((x, q) => !x || Math.abs(q[0] - r.t) < Math.abs(x[0] - r.t) ? q : x, null); if (b && Math.abs(b[0] - r.t) <= 12) { r.hr = b[1]; n++; } });
    t.rows = slimRows(rows); t.source = label || ''; t.run = Object.assign({ acc: rows[rows.length - 1].t, f: 1 }, t.run, { startedAt: null, done: true });
    save(); toast(rows.length + ' rows loaded' + (n ? ' · ❤️ strap heart rate added' : '')); step = 'report'; render();
  }
  const rmrLoad = t => (SRV.on ? `<div class="card noprint"><h2>🖥️ KORR's RMR file</h2><div id="korrList" class="muted">Loading…</div></div>` : '') + `<div class="card noprint"><p>${SRV.on ? 'Or choose' : 'Choose'} the RMR CSV on this device.</p><input type="file" id="csvFile" accept=".csv,text/csv"></div>`;
  function rmrReport(t, p) {
    if (!t.rows) return `<h1>📄 RMR result</h1>${rmrLoad(t)}`;
    const v = rmrVerdict(t, p), w = v.window, sim = /^🧪/.test(t.source || ''), tr = a => `<tr>${a.map(x => `<td>${x}</td>`).join('')}</tr>`, last = t.rows[t.rows.length - 1].t;
    const li = (a, i) => a.map(x => `<div style="display:flex;gap:8px;margin:6px 0"><span>${i}</span><span>${esc(x)}</span></div>`).join('');
    const top = v.days.length ? v.days[v.days.length - 1].kcal : 1, cols = ['#38a3ff', '#25c26e', '#ffb020', '#ff5a6a'], pics = ['🪑', '🚶', '🚴', '🏋️'];
    return `<div style="background:var(--card);border:3px solid ${v.ok ? RC.done : RC.repeat};border-radius:18px;padding:8px 0 4px" class="noprint">${ringSvg({ ...rmrState({ ...t, run: { done: true, acc: last } }, p), tiles: null, left: A.fmtTime(last), word: v.ok ? 'Good test' : 'Repeat test', note: v.ok ? `steady from ${A.fmtTime(Math.max(300, w.from - 15))} to ${A.fmtTime(w.to)}` : rmrWhy(v) })}</div>
    ${v.fails.length ? `<div class="card" style="border-color:${RC.repeat}">${li(v.fails, '🔴')}</div>` : ''}${v.cautions.length ? `<div class="card" style="border-color:${RC.measuring}">${li(v.cautions, '🟡')}</div>` : ''}
    <div class="report" id="rpt"><h2>Resting metabolic rate${sim ? ' · 🧪 practice, not a real test' : ''}</h2><table>${tr(['<b>Client</b>', esc(p.name)])}${tr(['<b>Date</b>', t.date])}${tr(['<b>Test</b>', esc(t.protocol.name) + ', ' + A.fmtTime(last)])}${tr(['<b>Technician</b>', esc(S.settings.tech)])}</table>
    ${v.ok ? `<div class="grid2 pg" style="margin-top:10px"><div class="stat"><b>${v.kcal.toLocaleString('en-US')}</b><span>measured, kcal a day</span></div><div class="stat"><b>${v.predicted ? v.predicted.toLocaleString('en-US') : '–'}</b><span>${v.predicted ? 'formula for this size and age' : 'formula needs height, weight, birthday'}</span></div></div>
    <div class="pg"><h3>Fuel at rest</h3><div style="display:flex;height:34px;border-radius:10px;overflow:hidden;font-weight:700;color:#1b2430"><div style="width:${v.fatPct}%;background:#ffb020;display:flex;align-items:center;justify-content:center">${v.fatPct >= 15 ? '🥑 ' + v.fatPct + '% fat' : ''}</div><div style="width:${v.choPct}%;background:#7cc4ff;display:flex;align-items:center;justify-content:center">${v.choPct >= 15 ? '🍞 ' + v.choPct + '% carbs' : ''}</div></div></div>
    <div class="pg"><h3>Calories for a whole day</h3>${v.days.map((d, i) => `<div style="display:flex;align-items:center;gap:8px;margin:6px 0"><span style="font-size:24px">${pics[i]}</span><div style="flex:1"><div style="font-size:13px">${d.name}</div><div style="background:${cols[i]};width:${Math.round(d.kcal / top * 100)}%;border-radius:8px;padding:5px 10px;color:#0b121a;font-weight:800">${d.kcal.toLocaleString('en-US')}</div></div></div>`).join('')}</div>` : '<p><b>No calorie number:</b> this test has to be repeated.</p>'}
    <div class="pg"><h3>Oxygen and CO2 (mL/min)</h3><canvas id="rmrChart" height="190"></canvas></div>
    ${w ? `<table>${tr(['Steadiness (10% or less)', `VO2 ${w.cvVo2.toFixed(1)}%, CO2 ${w.cvVco2.toFixed(1)}%`])}${tr(['RER', w.rer.toFixed(2)])}${tr(['Breaths a minute', w.rr == null ? '–' : w.rr.toFixed(0)])}${tr(['Heart rate', w.hr == null ? 'not recorded' : w.hr.toFixed(0) + ' bpm'])}</table>` : ''}</div>
    <div class="row noprint" style="margin-top:10px"><button class="pri grow" data-act="print">🖨 Print / PDF</button><button class="grow" data-act="rmrCsv">CSV</button></div>
    ${sim ? '' : `<div class="card noprint"><div class="muted">📄 ${esc(t.source)}</div></div>`}${sim ? '' : rmrLoad(t)}`;
  }
  function rmrChart() {
    const t = test(view.id), el = document.getElementById('rmrChart'); if (!el || !window.Chart || !t.rows) return;
    const w = M.best(t.rows), rows = t.rows, inW = r => w && r.t >= w.from && r.t <= w.to, line = (label, k, c) => ({ label, data: rows.map(r => r[k]), borderColor: c, backgroundColor: c, pointRadius: 0, borderWidth: 2 });
    charts.push(new Chart(el, { type: 'line', data: { labels: rows.map(r => A.fmtTime(r.t)), datasets: [line('Oxygen', 'vo2', '#0891b2'), line('CO2', 'vco2', '#7c3aed'), { label: 'Calmest 5 minutes', data: rows.map(r => inW(r) ? r.vo2 : null), borderColor: '#25c26e', backgroundColor: '#25c26e', pointRadius: 0, borderWidth: 7 }] }, options: { responsive: true, animation: false, plugins: { legend: { labels: { color: '#1b2430' } } }, scales: { x: { ticks: { color: '#4a6272', maxTicksLimit: 8 } }, y: { beginAtZero: true, ticks: { color: '#4a6272' } } } } }));
  }
  function rmrCsv(t) {
    const p = profile(t.profileId) || {}, f = x => x == null ? '' : Math.round(x * 1000) / 1000;
    download(fname(p, t) + '.csv', new Blob([['Time,VO2 mL/min,VCO2 mL/min,RER,Breaths/min,Tidal volume mL,HR bpm'].concat(t.rows.map(r => [A.fmtTime(r.t), f(r.vo2), f(r.vco2), f(r.rer), f(r.rr), f(r.vt), f(r.hr)].join(','))).join('\r\n')], { type: 'text/csv' }));
  }

  // ---------- computation ----------
  function compute(t, p) {
    if (!t.rows) return null;
    const cl = A.cleanRows(t.rows, Object.assign({ dropZeroRows: false }, t.clean)).rows;
    if (cl.length < 8) return null;
    const ph = A.splitPhases(cl), rows = cl;
    const pk = rows[ph.peakIndex], vo2 = ph.peakVo2;
    const th = A.thresholds(ph.test);
    // Recovery is timed from the end of exercise: the later of peak VO2 and the second-to-last test row
    // (matches KORR on the reference test; stays correct when VO2 plateaus early).
    const ancIdx = Math.max(ph.peakIndex, ph.test.length - 2), anc = rows[ancIdx];
    const fullIdx = t.rows.findIndex(r => r.t === anc.t), rec = A.recovery(fullIdx >= 0 ? t.rows : rows, fullIdx >= 0 ? fullIdx : ancIdx);
    const age = ageOf(p.dob, t.date);
    const level = age != null ? A.fitnessLevel(vo2, p.sex, age, S.settings.standards) : null;
    const maxSpeed = Math.max(...ph.test.map(r => r.speed || 0)), maxWatts = Math.max(...ph.test.map(r => r.watts || 0));
    const maxHr = pk.hr;
    const first = ph.test[0];
    // lactate table
    const ss = allStages(t), lac = [];
    if (t.pre.restLactate !== undefined && t.pre.restLactate !== '') lac.push({ time: 0, hr: t.pre.restHr ? +t.pre.restHr : null, rpe: 0, speed: 0, lactate: +t.pre.restLactate });
    ss.forEach(s => {
      const l = t.log[s.n]; if (!l || l.lactate == null || l.lactate === '') return;
      const near = rows.reduce((b, r) => !b || Math.abs(r.t - s.endSec) < Math.abs(b.t - s.endSec) ? r : b, null);
      lac.push({ time: s.endSec, hr: l.hr2 != null && l.hr2 !== '' ? +l.hr2 : (l.hr ? +l.hr : near && near.hr), rpe: l.rpe, speed: s.speed, watts: s.watts, lactate: +l.lactate });
    });
    const lt = lac.length >= 4 ? A.lactateThresholds(lac) : null;
    // Thresholds, zones and fuel mix: Kristen's RER method (same rules as the VO2 Terminal, so both reports agree).
    // The breathing-curve numbers (th) are kept only as a second opinion.
    const ex = new Set(t.clean.exclude || []), ts = +t.clean.trimStart || 0, te = t.clean.trimEnd;
    const K = A.kristen(t.rows, { bike: t.protocol.mode === 'bike', lt2Hr: lt && lt.lt2 && lt.lt2.hr, aetHr: t.over.aetHr, antHr: t.over.atHr,
      keep: r => !ex.has(r.t) && r.t >= ts && (te == null || te === '' || r.t <= +te) });
    return { rows, ph, pk, vo2, th, K, rec, aetHr: K.aet, atHr: K.ant, zones: K.zones, age, level, maxSpeed, maxWatts, maxHr, first, fuel: K.bins, lac, lt };
  }

  // ---------- report ----------
  // Final report = Bobby's VO2 Terminal run on the computer with this test's data.
  let finalBusy = false; const finalRes = {};
  function finalHtml(t) {
    const r = finalRes[t.id]; if (!r) return '';
    if (!r.ok) return `<div class="card" style="border-color:var(--bad)"><b>🔴 Not built</b><pre style="white-space:pre-wrap;font-size:13px">${esc(r.error || 'Unknown error')}</pre></div>`;
    const clean = /All checks passed/i.test(r.review || ''), pdfs = (r.files || []).filter(f => /\.pdf$/i.test(f));
    return `<div class="card" style="border-color:${clean ? 'var(--ok)' : 'var(--warn)'}"><b>${clean ? '🟢 Built · all checks passed' : '🟡 Built · needs a look before sending'}</b>
      <pre style="white-space:pre-wrap;font-size:13px">${esc(r.review || '')}</pre>
      ${pdfs.map(f => `<button class="pri big" data-act="finalOpen" data-name="${esc(f)}" style="margin:4px 0">📄 Open PDF</button>`).join('')}
      <div class="muted">📁 ${esc(r.outDir)}<br>Used: ${esc(r.used || '')}</div></div>`;
  }
  async function finalRun(t) {
    if (finalBusy) return; finalBusy = true; render();
    try {
      if (SRV.dirty) await push();
      const local = ['localhost', '127.0.0.1'].includes(location.hostname);   // only pop the folder + email draft open when sitting at the computer
      finalRes[t.id] = await (await api('/api/final', { method: 'POST', body: JSON.stringify({ testId: t.id, open: local }) })).json();
    } catch (e) { finalRes[t.id] = { ok: false, error: 'Computer not reachable' }; }
    finalBusy = false; render();
  }
  async function finalOpen(t, name) {
    try { const r = await api('/api/final/file?test=' + encodeURIComponent(t.id) + '&name=' + encodeURIComponent(name)); if (!r.ok) throw 0; const u = URL.createObjectURL(await r.blob()); if (!window.open(u, '_blank')) location.href = u; }
    catch (e) { toast('Could not open the PDF'); }
  }
  function reportView(t, p) {
    const R = compute(t, p);
    if (!R) return `<h1>📄 Report</h1><div class="card"><p>Add the KORR CSV in 📥 first.</p><button class="pri" data-act="step" data-s="data">Go to data</button></div>`;
    const P = t.protocol, run = P.mode === 'run', Z = R.zones;
    const tr = (a) => `<tr>${a.map(x => `<td>${x}</td>`).join('')}</tr>`;
    return `<div class="card noprint"><h2>🎚 Thresholds</h2><p class="muted">Found with Kristen's RER method, the same as the 🏁 Final report. Type your own to override.</p>
      <div class="grid2"><div><label>Aerobic HR (found ${R.K.th.aet && R.K.th.aet.hr != null ? Math.floor(R.K.th.aet.hr) : '–'})</label><input type="number" data-t="over.aetHr" value="${esc(t.over.aetHr)}"></div><div><label>Anaerobic HR (found ${R.K.th[R.K.antKey] && R.K.th[R.K.antKey].hr != null ? Math.floor(R.K.th[R.K.antKey].hr) : '–'})</label><input type="number" data-t="over.atHr" value="${esc(t.over.atHr)}"></div></div>
      <p class="muted">Second opinion from the breathing curves (KORR-style): aerobic ${R.th.aet ? R.th.aet.hr : '–'}, anaerobic ${R.th.at ? R.th.at.hr : '–'}.</p>
      ${R.K.notes.concat(R.K.review).map(n => `<div class="muted">• ${esc(n)}</div>`).join('')}
      <div class="row" style="margin-top:10px"><button class="pri grow" data-act="print">🖨 Print / PDF</button><button class="grow" data-act="xlsx">📊 Excel</button><button class="grow" data-act="csvOut">CSV</button></div>
      ${SRV.on ? `<button class="big" data-act="finalRpt" style="margin-top:10px;background:#7c3aed;border-color:#7c3aed;color:#fff" ${finalBusy ? 'disabled' : ''}>${finalBusy ? '⏳ Building…' : '🏁 Final report'}</button><p class="muted">Runs the VO2 Terminal on the computer: Kristen-style cleaning, the SSL PDF and the email draft.</p>${finalHtml(t)}` : ''}</div>
    <div class="report" id="rpt">
    <h2>VO2 Max${P.lactate ? ' & Lactate' : ''} Test – ${run ? 'Run' : 'Bike'} Summary</h2>
    <div class="pg"><h3>Athlete snapshot</h3><table>${tr(['<b>Athlete</b>', esc(p.name)])}${tr(['<b>Age</b>', R.age ?? '–'])}${tr(['<b>Date</b>', t.date])}${tr(['<b>Test</b>', esc(P.name)])}${tr(['<b>Protocol</b>', protoText(P)])}${tr(['<b>Technician</b>', esc(S.settings.tech)])}</table></div>
    <div class="pg"><h3>Key results</h3><div class="grid2"><div class="stat"><b>${fix(R.vo2)}</b><span>VO2 max (mL/kg/min)</span></div><div class="stat"><b>${R.level || '–'}</b><span>Fitness level</span></div><div class="stat"><b>${run ? fix(R.maxSpeed) + ' mph' : (R.maxWatts ? fix(R.maxWatts, 0) + ' W' : '–')}</b><span>${run ? 'Max speed' : 'Max power'}</span></div><div class="stat"><b>${R.maxHr}</b><span>Max HR (bpm)</span></div></div>
    ${R.level ? `<p>Your VO2 max of ${fix(R.vo2)} places you in the <b>${R.level}</b> range for ${esc(p.sex)}s aged ${R.age}.</p>` : '<p class="warn">Fitness level needs a standards table for this sex and age (Settings).</p>'}</div>
    <div class="pg"><h3>Physiological thresholds</h3><div class="grid2"><div class="stat"><b>${R.aetHr || '–'}</b><span>Aerobic threshold (bpm)</span></div><div class="stat"><b>${R.atHr || '–'}</b><span>Anaerobic threshold (bpm)</span></div></div></div>
    <div class="pg"><h3>Training zones</h3>${Z.length ? Z.map((z, i) => `<div class="zonebar" style="background:${ZCOL[i]}"><span>${z.name} · ${esc(z.label)}</span><span>${z.hi ? z.lo + '–' + z.hi : z.lo + '+'} bpm</span></div>`).join('') + '<p class="muted">Zones from RER (Kristen\'s method).</p>' : ''}</div>
    <div class="pg"><h3>Coach's key takeaways</h3>${['strengths', 'limiters', 'priority'].map(k => `<label style="color:#4a6272">${{ strengths: 'Strengths', limiters: 'Limiters', priority: 'Training priority' }[k]}</label><textarea data-t="coach.${k}" style="background:#eef5f8;color:#1b2430">${esc(t.coach[k])}</textarea>`).join('')}</div>
    <h2>Athlete &amp; test data</h2><div class="pg"><table>${[['Hydration (1–10)', t.pre.hydration], ['Caffeine', (t.pre.caffeine || '') + ' ' + (t.pre.caffeineAmt || '')], ['Pre-test BP', t.pre.bp], ['Exercise before', (t.pre.exercise || '') + ' ' + (t.pre.exerciseDetail || '')], ['Fasting', (t.pre.fasting || '') + ' ' + (t.pre.fastingHrs || '')], ['Resting HR / VO2 / lactate', [t.pre.restHr, t.pre.restVo2, t.pre.restLactate].map(x => x || '–').join(' / ')]].map(([a, b]) => tr([a, esc(b) || '–'])).join('')}</table>
    <h3>Protocol</h3><table><tr><th>Stage</th><th>Time</th><th>${run ? 'Speed' : 'Watts'}</th>${run ? '<th>Incline</th>' : ''}</tr>${allStages(t).map(s => tr([s.n, A.fmtTime(s.startSec) + '–' + A.fmtTime(s.endSec), run ? s.speed : s.watts].concat(run ? [s.incline + '%'] : []))).join('')}</table></div>
    <h2>VO2 Test results</h2>
    <div class="pg"><h3>Cardio strength: start vs max</h3><table><tr><th></th><th>Start</th><th>Max</th></tr>${tr(['VO2', fix(R.first.vo2kg), fix(R.vo2)])}${tr(['HR', fix(R.first.hr, 0), R.pk.hr])}${run ? tr(['Speed (mph)', fix(R.first.speed), fix(R.maxSpeed)]) : tr(['Power (W)', fix(R.first.watts, 0), fix(R.maxWatts || null, 0)])}${tr(['Cals/hr', fix(R.first.cals, 0), fix(R.pk.cals, 0)])}</table></div>
    <div class="pg"><h3>Recovery heart rate</h3><table><tr><th></th><th>HR</th><th>Drop</th><th>%</th></tr>${tr(['Peak', R.rec.peakHr, '', ''])}${tr(['1 min', R.rec.min1 ?? '–', R.rec.drop1 ?? '–', R.rec.pct1 != null ? R.rec.pct1 + '%' : '–'])}${tr(['2 min', R.rec.min2 ?? '–', R.rec.drop2 ?? '–', R.rec.pct2 != null ? R.rec.pct2 + '%' : '–'])}</table></div>
    <div class="pg"><h3>Fuel use by heart rate</h3><div style="overflow-x:auto"><table><tr><th>HR</th><th>${run ? 'mph' : 'W'}</th><th>Cal/hr</th><th>Fat %</th><th>Fat cal</th><th>CHO %</th><th>CHO cal</th><th>30%</th><th>10%</th></tr>${R.fuel.map(f => f.n ? tr([f.hr, fix(f.speed, run ? 1 : 0), fix(f.cals, 0), fix(f.fatPct, 0), fix(f.fat, 0), fix(f.choPct, 0), fix(f.cho, 0), fix(f.c30, 0), fix(f.c10, 0)]) : tr([f.hr, '–', '–', '–', '–', '–', '–', '–', '–'])).join('')}</table></div></div>
    <div class="pg"><canvas id="c1" height="200"></canvas></div><div class="pg"><canvas id="c2" height="200"></canvas></div><div class="pg"><canvas id="c3" height="200"></canvas></div>
    ${R.lac.length ? `<h2>Lactate test data</h2><div class="pg"><table><tr><th>Time</th><th>HR</th><th>RPE</th><th>${run ? 'Speed' : 'Watts'}</th><th>Lactate</th></tr>${R.lac.map(l => tr([A.fmtTime(l.time), l.hr ?? '–', l.rpe ?? '–', run ? fix(l.speed) : (l.watts ?? '–'), fix(l.lactate)])).join('')}</table>
      ${R.lt ? `<p>LT1 (2.0 mmol/L): ~${fix(R.lt.lt1.hr, 0)} bpm${run ? ' / ' + fix(R.lt.lt1.speed) + ' mph' : ''}<br>LT2 (4.0 mmol/L): ~${fix(R.lt.lt2.hr, 0)} bpm${run ? ' / ' + fix(R.lt.lt2.speed) + ' mph' : ''}</p>` : '<p class="muted">Need at least 4 lactate readings for thresholds.</p>'}</div><div class="pg"><canvas id="c4" height="200"></canvas></div>` : ''}
    </div>`;
  }
  const protoText = P => P.mode === 'run' ? `${P.startSpeed} mph start, +${P.speedStep} mph every ${P.stageSec / 60} min, ${P.incline}% incline` : `${P.startWatts} W start, +${P.wattStep} W every ${P.stageSec / 60} min`;

  function drawCharts() {
    const t = test(view.id), p = profile(t.profileId), R = compute(t, p); if (!R || !window.Chart) return;
    const mk = (id, cfg) => { const el = document.getElementById(id); if (el) charts.push(new Chart(el, cfg)); };
    const rows = R.rows, lab = rows.map(r => A.fmtTime(r.t)), base = { responsive: true, animation: false, plugins: { legend: { labels: { color: '#1b2430' } } }, scales: { x: { ticks: { color: '#4a6272', maxTicksLimit: 8 } }, y: { ticks: { color: '#4a6272' } } } };
    const line = (label, key, color, ax) => ({ label, data: rows.map(r => key === 'vo2kg' && !r[key] ? null : r[key]), borderColor: color, backgroundColor: color, pointRadius: 0, borderWidth: 2, yAxisID: ax || 'y' });
    mk('c1', { type: 'line', data: { labels: lab, datasets: [line('VO2 (mL/kg/min)', 'vo2kg', '#0891b2'), line('VCO2 (mL/kg/min)', 'vco2kg', '#7c3aed'), line('HR (bpm)', 'hr', '#dc2626', 'y1')] }, options: { ...base, scales: { ...base.scales, y1: { position: 'right', grid: { drawOnChartArea: false }, ticks: { color: '#4a6272' } } }, plugins: { ...base.plugins, title: { display: true, text: 'VO2, VCO2 and heart rate' } } } });
    mk('c2', { type: 'line', data: { labels: lab, datasets: [line('VE/VO2', 'veVo2', '#2563eb'), line('VE/VCO2', 'veVco2', '#f97316')] }, options: { ...base, plugins: { ...base.plugins, title: { display: true, text: 'Ventilatory equivalents' } } } });
    const f = R.fuel.filter(x => x.n);
    mk('c3', { type: 'bar', data: { labels: f.map(x => x.hr), datasets: [{ label: 'Fat cal/hr', data: f.map(x => x.fat), backgroundColor: '#f59e0b' }, { label: 'CHO cal/hr', data: f.map(x => x.cho), backgroundColor: '#3b82f6' }, { type: 'line', label: '30% of total', data: f.map(x => x.c30), borderColor: '#16a34a', pointRadius: 0 }, { type: 'line', label: '10% of total', data: f.map(x => x.c10), borderColor: '#dc2626', pointRadius: 0 }] }, options: { ...base, plugins: { ...base.plugins, title: { display: true, text: 'Metabolic efficiency by HR' } } } });
    if (R.lac.length) {
      const pts = R.lac.filter(l => l.hr != null).map(l => ({ x: l.hr, y: l.lactate })); const ds = [{ type: 'scatter', label: 'Lactate', data: pts, backgroundColor: '#dc2626' }];
      if (pts.length >= 4) { const co = A.polyfit2(pts.map(q => q.x), pts.map(q => q.y)), lo = Math.min(...pts.map(q => q.x)), hi = Math.max(...pts.map(q => q.x)), cur = []; for (let x = lo; x <= hi; x += (hi - lo) / 30) cur.push({ x, y: co[0] + co[1] * x + co[2] * x * x }); ds.push({ type: 'line', label: 'Trend', data: cur, borderColor: '#0891b2', pointRadius: 0 }); }
      mk('c4', { type: 'scatter', data: { datasets: ds }, options: { ...base, scales: { x: { type: 'linear', title: { display: true, text: 'HR (bpm)' }, ticks: { color: '#4a6272' } }, y: { title: { display: true, text: 'mmol/L' }, ticks: { color: '#4a6272' } } }, plugins: { ...base.plugins, title: { display: true, text: 'Lactate vs heart rate' } } } });
    }
  }

  // ---------- export ----------
  const HEAD = ['Time', 'HR', 'Tidal Volume', 'Respiratory Rate', 'Incline', 'Speed', 'VO2', 'VO2', 'VO2', 'VE/VO2', 'VE', 'VCO2', 'VCO2', 'VCO2', 'VE/VCO2', 'RER', 'Calories', 'CHO', 'Fat', 'Fat', 'CHO'];
  const UNITS = ['min:sec', 'BPM', 'mL', 'breaths / min', 'Percent', 'MPH', 'mL', 'mL/min', 'mL/kg/min', '', 'L/min', 'mL', 'mL/min', 'mL/kg/min', '', '', 'Cals/hr', 'Cals/hr', 'Cals/hr', '%', '%'];
  const dataRows = rows => rows.map(r => A.COLS.map(k => k === 'time' ? A.fmtTime(r.t) : (r[k] == null ? '-' : r[k])));
  function exportXlsx() {
    const t = test(view.id), p = profile(t.profileId), R = compute(t, p); if (!R) return toast('Add KORR data first');
    const wb = XLSX.utils.book_new(), P = t.protocol, run = P.mode === 'run', add = (n, a) => XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(a), n);
    add('Summary', [['Athlete', p.name], ['Age', R.age], ['Sex', p.sex], ['Date', t.date], ['Test', P.name], ['Protocol', protoText(P)], ['Technician', S.settings.tech], [], ['VO2 max', R.vo2], ['Fitness level', R.level], ['Max HR', R.maxHr], [run ? 'Max speed' : 'Max watts', run ? R.maxSpeed : R.maxWatts], ['Aerobic threshold HR', R.aetHr], ['Anaerobic threshold HR', R.atHr], [], ['Recovery', 'HR', 'Drop', '%'], ['Peak', R.rec.peakHr], ['1 min', R.rec.min1, R.rec.drop1, R.rec.pct1], ['2 min', R.rec.min2, R.rec.drop2, R.rec.pct2], [], ['Strengths', t.coach.strengths], ['Limiters', t.coach.limiters], ['Training priority', t.coach.priority]]);
    add('Zones', [['Zone', 'Name', 'Low HR', 'High HR']].concat(R.zones.map(z => [z.name, z.label, z.lo, z.hi || ''])));
    add('Pre-test', Object.entries(t.pre).map(([k, v]) => [k, v]));
    add('Protocol', [['Stage', 'Start', 'End', run ? 'Speed' : 'Watts', 'Incline']].concat(allStages(t).map(s => [s.n, A.fmtTime(s.startSec), A.fmtTime(s.endSec), run ? s.speed : s.watts, s.incline ?? ''])));
    add('Fuel by HR', [['HR', 'n', 'Speed', 'Cals/hr', 'Fat %', 'Fat cals', 'CHO %', 'CHO cals', '30%', '10%']].concat(R.fuel.map(f => f.n ? [f.hr, f.n, f.speed, f.cals, f.fatPct, f.fat, f.choPct, f.cho, f.c30, f.c10] : [f.hr])));
    add('Stage log', [['Stage', run ? 'Speed' : 'Watts', 'HR1', 'HR2', 'RPE', 'Lactate']].concat(allStages(t).map(x => { const l = t.log[x.n] || {}; return [x.n, run ? x.speed : x.watts, l.hr1 ?? '', l.hr2 ?? l.hr ?? '', l.rpe ?? '', l.lactate ?? '']; })));
    add('Lactate', [['Time', 'HR', 'RPE', 'Speed/Watts', 'Lactate']].concat(R.lac.map(l => [A.fmtTime(l.time), l.hr, l.rpe, run ? l.speed : l.watts, l.lactate])));
    add('KORR data (clean)', [HEAD, UNITS].concat(dataRows(R.rows)));
    add('KORR data (original)', [HEAD, UNITS].concat(dataRows(t.rows)));
    XLSX.writeFile(wb, fname(p, t) + '.xlsx');
  }
  const fname = (p, t) => (p.name || 'client').replace(/[^\w]+/g, '') + '_' + t.protocol.id + '_' + t.date;
  function exportCsv() { const t = test(view.id), p = profile(t.profileId), R = compute(t, p); if (!R) return; const q = v => /[",]/.test(v) ? '"' + v + '"' : v; const out = [HEAD, UNITS].concat(dataRows(R.rows)).map(r => r.map(x => '"' + x + '"').join(',')).join('\r\n'); download(fname(p, t) + '.csv', new Blob([out], { type: 'text/csv' })); }

  // ---------- events ----------
  const setPath = (o, path, v) => { const k = path.split('.'); let c = o; while (k.length > 1) { const n = k.shift(); c = c[n] = c[n] || {}; } c[k[0]] = v; };
  document.addEventListener('click', e => {
    const el = e.target.closest('[data-act]'); if (!el) return;
    const a = el.dataset.act, id = el.dataset.id, t = view.name === 'test' ? test(view.id) : null;
    if (a === 'nav') { view = { name: el.dataset.v }; render(); }
    else if (a === 'newClient') { view = { name: 'client', id: 'new' }; render(); }
    else if (a === 'openClient') { view = { name: 'client', id }; render(); }
    else if (a === 'saveClient') { const d = view.draft; if (!d.name.trim()) return toast('Name needed'); delete d._new; const i = S.profiles.findIndex(x => x.id === d.id); if (i < 0) S.profiles.push(d); else S.profiles[i] = d; save(); view = { name: 'client', id: d.id }; toast('Saved'); render(); }
    else if (a === 'delClient') { if (confirm('Delete this client and all their tests?')) { S.profiles = S.profiles.filter(x => x.id !== view.id); S.tests = S.tests.filter(x => x.profileId !== view.id); save(); view = { name: 'clients' }; render(); } }
    else if (a === 'newTest') newTest(id);
    else if (a === 'newRmr') newTest(id, { id: 'rmr', mode: 'rmr', name: 'RMR · Quick', rmr: 'quick' });
    else if (a === 'rmrMode') { t.protocol.rmr = el.dataset.m; t.protocol.name = el.dataset.m === 'full' ? 'RMR · Full 20' : 'RMR · Quick'; save(); render(); }
    else if (a === 'rmrCheck') { const c = t.checks = t.checks || {}, k = el.dataset.k; c[k] = c[k] === true ? false : c[k] === false ? null : true; save(); render(); }
    else if (a === 'rmrAll') { t.checks = Object.fromEntries(M.CHECKS.map(c => [c.k, true])); save(); render(); }
    else if (a === 'rmrGo') rmrGo(t);
    else if (a === 'rmrEnd') { if (confirm('End the RMR test?')) rmrFinish(t, rmrLast.rows, 'hand'); }
    else if (a === 'rmrCsv') rmrCsv(t);
    else if (a === 'openTest') { const T = test(id), k = tState(T).k; view = { name: 'test', id }; step = k === 'live' || k === 'paused' ? 'run' : T.rows ? 'report' : 'pre'; render(); }
    else if (a === 'openLive') { view = { name: 'test', id }; step = 'run'; render(); }
    else if (a === 'step') { step = el.dataset.s; logN = null; render(); }
    else if (a === 'runStart') { const fresh = !t.run || !t.run.acc; t.run = t.run || { acc: 0, manualIdx: 0 }; if (fresh) { t.run.f = simOn() ? +S.settings.sim.factor || 1 : 1; if (simOn()) simStart(t); } else if (simOn()) api('/api/sim/pause', { method: 'POST', body: JSON.stringify({ on: false }) }); t.run.startedAt = now(); save(); render(); }
    else if (a === 'runPause') { t.run.acc = elapsed(t); t.run.startedAt = null; if (simOn()) api('/api/sim/pause', { method: 'POST', body: JSON.stringify({ on: true }) }); save(); render(); }
    else if (a === 'runNext') { t.run.manualIdx = (t.run.manualIdx || 0) + 1; t.run.manualStartEl = elapsed(t); if (simOn()) api('/api/sim/stage', { method: 'POST', body: JSON.stringify({ index: t.run.manualIdx }) }); save(); beep(); render(); }
    else if (a === 'runStop') { if (confirm('End the test?')) { closeStage(t, stageOf(t, elapsed(t)).s.n); t.run.acc = elapsed(t); t.run.startedAt = null; t.run.done = true; if (SRV.on) api('/api/sim/stop', { method: 'POST', body: '{}' }); save(); toast(simOn() ? 'Recovery is being recorded. Import it in 📥 when the light says done.' : 'Test ended'); render(); } }
    else if (a === 'pickStage') { const n = +el.dataset.n; logN = n > 0 ? n : null; render(); }
    else if (a === 'swapCsv') $('#csvFile').click();
    else if (a === 'finalRpt') finalRun(t);
    else if (a === 'finalOpen') finalOpen(t, el.dataset.name);
    else if (a === 'replay') { liveBuf = []; liveSeq = 0; api('/api/sim/replay', { method: 'POST', body: JSON.stringify({ rows: t.rows, protocol: t.protocol, factor: +el.dataset.f || 10 }) }).then(() => { replayTid = t.id; render(); }).catch(() => toast('Computer not reachable')); }
    else if (a === 'replayStop') { replayTid = null; api('/api/sim/reset', { method: 'POST', body: '{}' }).catch(() => { }); render(); }
    else if (a === 'fillHr') { const n = fillHrFromRows(t); save(); toast(n ? `❤️ ${n} heart rates filled` : 'Nothing empty to fill'); render(); }
    else if (a === 'dropCsv') { if (confirm('Remove imported data?')) { t.rows = null; t.speedFromProtocol = false; save(); render(); } }
    else if (a === 'trimPeak') { const ph = A.splitPhases(t.rows); t.clean.trimEnd = ph.test[ph.test.length - 1].t; save(); render(); }
    else if (a === 'trimReset') { t.clean = { trimStart: 0, trimEnd: null, exclude: [] }; save(); render(); }
    else if (a === 'print') window.print();
    else if (a === 'xlsx') exportXlsx();
    else if (a === 'csvOut') exportCsv();
    else if (a === 'saveStd') { try { S.settings.standards = JSON.parse($('#stdJson').value); save(); toast('Saved'); } catch (er) { toast('Not valid JSON'); } }
    else if (a === 'backup') download('ssl-vo2-backup-' + localDay() + '.json', new Blob([JSON.stringify(S)], { type: 'application/json' }));
    else if (a === 'restore') $('#restoreFile').click();
    else if (a === 'pinGo') { SRV.pin = ($('#pinIn').value || '').trim(); try { localStorage.setItem('ssl_vo2_pin', SRV.pin); } catch (e) { } api('/api/state?since=-1').then(r => { if (r.status === 429) toast('Too many wrong PINs. Wait a minute, or scan the QR code on the laptop.'); else if (r.status === 401) toast('Wrong PIN'); else connect(); }).catch(() => toast('Computer not reachable')); }
    else if (a === 'restStart') restStart(t);
    else if (a === 'strapConnect') strapConnect();
    else if (a === 'cueSave') { const v = $('#cueIn').value; if (cue && v !== '') { const T = test(cue.tid); T.log[cue.n] = T.log[cue.n] || {}; T.log[cue.n][cue.k] = +v; save(); updateLogUi(T, cue.n); toast('Saved'); } cue = null; paintCue(); }
    else if (a === 'cueClose') { cue = null; paintCue(); }
    else if (a === 'simImport') { api('/api/sim/rows').then(r => r.json()).then(j => { if (!j.rows || j.rows.length < 8) return toast('No recording yet'); t.rows = j.rows; t.source = '🧪 Simulator ' + new Date().toLocaleString(); t.clean = { trimStart: 0, trimEnd: null, exclude: [] }; afterRows(t); save(); render(); }).catch(() => toast('Computer not reachable')); }
    else if (a === 'korrPick') { const name = el.dataset.name; api('/api/korr/file?name=' + encodeURIComponent(name)).then(r => r.ok ? r.text() : Promise.reject()).then(txt => importCsv(t, txt, name)).catch(() => toast('Could not load that file')); }
    else if (a === 'korrDirSave') { api('/api/korr/dir', { method: 'POST', body: JSON.stringify({ dir: $('#korrDir').value.trim() }) }).then(r => r.json()).then(j => toast(j.ok ? 'Folder saved' : j.error)).catch(() => toast('Computer not reachable')); }
    else if (a === 'devStart') { api('/api/serial/start', { method: 'POST', body: JSON.stringify({ port: $('#devPort').value, baud: +$('#devBaud').value }) }).then(r => r.json()).then(j => toast(j.ok ? 'Recording' : j.error)); }
    else if (a === 'devStop') { api('/api/serial/stop', { method: 'POST', body: '{}' }).then(r => r.json()).then(j => toast('Saved ' + j.bytes + ' bytes')); }
  });
  document.addEventListener('input', e => { if (e.target.id === 'cueIn' && cue) cue.v = e.target.value; });
  document.addEventListener('change', e => {
    const el = e.target, t = view.name === 'test' ? test(view.id) : null;
    if (el.dataset.pf) { view.draft[el.dataset.pf] = el.value; return; }
    if (el.dataset.sf) { S.settings[el.dataset.sf] = el.value; save(); return; }
    if (el.dataset.sim) { S.settings.sim[el.dataset.sim] = el.type === 'checkbox' ? el.checked : el.dataset.sim === 'rmrKind' ? el.value : +el.value; save(); return; }
    if (el.dataset.sl) { S.settings.limits[el.dataset.sl] = +el.value; save(); return; }
    if (el.dataset.zr) { const [i, k] = el.dataset.zr.split('.'); S.settings.zoneRule[i][k][1] = +el.value; save(); return; }
    if (el.dataset.act === 'preset') { const pr = JSON.parse(JSON.stringify(A.PROTOCOLS[el.value])); t.protocol = pr; save(); render(); return; }
    if (!t) { if (el.id === 'restoreFile' && el.files[0]) el.files[0].text().then(x => { try { const nS = JSON.parse(x); if (!nS || !Array.isArray(nS.profiles) || !Array.isArray(nS.tests)) throw 0; nS.settings = Object.assign(defaults().settings, nS.settings); S = nS; save(); render(); toast('Restored'); } catch (er) { toast('Bad file'); } }); return; }
    if (el.dataset.t) {
      let v = el.type === 'checkbox' ? el.checked : (el.type === 'number' ? (el.value === '' ? (el.dataset.t === 'clean.trimEnd' ? null : '') : +el.value) : el.value);
      setPath(t, el.dataset.t, v); save();
      if (el.dataset.t.startsWith('pre.rest')) { const c = $('#chk'); if (c) c.innerHTML = chkHtml(A.pretestCheck(t.pre, S.settings.limits)); }
      else if (el.dataset.t.startsWith('protocol.') || el.dataset.t.startsWith('over.') || el.dataset.t.startsWith('clean.')) render();
    } else if (el.dataset.lg) { const [n, k] = el.dataset.lg.split('.'); t.log[n] = t.log[n] || {}; t.log[n][k] = el.value === '' ? '' : +el.value; if (t.log[n].auto) delete t.log[n].auto[k]; save(); }
    else if (el.dataset.ex) { const x = +el.dataset.ex, s = new Set(t.clean.exclude || []); el.checked ? s.add(x) : s.delete(x); t.clean.exclude = [...s]; save(); render(); }
    else if (el.id === 'csvFile' && el.files[0]) { const nm = el.files[0].name; el.files[0].text().then(txt => importCsv(t, txt, nm)); }
  });
  boot();
})();
