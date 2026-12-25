// Analysis for KORR CardioCoach exports. Pure functions, no DOM. Works in browser and Node.
(function (root) {
  const COLS = ['time','hr','vt','rr','incline','speed','vo2ml','vo2','vo2kg','veVo2','ve','vco2ml','vco2','vco2kg','veVco2','rer','cals','cho','fat','fatPct','choPct'];

  function parseTime(s) {
    const m = String(s).trim().match(/^(\d+):(\d{1,2})$/);
    return m ? (+m[1]) * 60 + (+m[2]) : NaN;
  }
  function fmtTime(sec) {
    sec = Math.max(0, Math.round(sec));
    return Math.floor(sec / 60) + ':' + String(sec % 60).padStart(2, '0');
  }
  function splitCsvLine(line) {
    const out = []; let cur = '', q = false;
    for (let i = 0; i < line.length; i++) {
      const c = line[i];
      if (c === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; }
      else if (c === ',' && !q) { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur); return out;
  }
  // Parse a KORR CSV (row 1 names, row 2 units, then data). Returns array of row objects.
  // Columns are matched by name + unit, so both KORR layouts work: the 21-column research export and the
  // short 11-column export (no speed/VE/VCO2 mL/min: those are derived where possible, speed stays empty).
  function colKey(name, unit) {
    const n = String(name || '').trim().toLowerCase(), u = String(unit || '').trim().toLowerCase().replace(/\s+/g, '');
    if (n === 'time') return 'time'; if (n === 'hr') return 'hr';
    if (n === 'tidal volume') return 'vt'; if (n === 'respiratory rate') return 'rr';
    if (n === 'incline') return 'incline'; if (n === 'speed') return 'speed';
    if (['resistance', 'power', 'workload', 'watts', 'load'].includes(n)) return 'watts';
    if (n === 've/vo2') return 'veVo2'; if (n === 've/vco2') return 'veVco2'; if (n === 've') return 've'; if (n === 'rer') return 'rer';
    if (n === 'vo2' || n === 'vco2') return n + (u === 'ml/kg/min' ? 'kg' : u === 'ml/min' ? '' : 'ml');
    if (n === 'calories') return u === 'cals/min' ? 'calsMin' : 'cals';
    if (n === 'cho' || n === 'fat') return n + (u === '%' ? 'Pct' : '');
    return null;
  }
  function parseKorrCsv(text) {
    const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 3) return [];
    const names = splitCsvLine(lines[0]), units = splitCsvLine(lines[1]);
    let keys = names.map((n, j) => colKey(n, units[j]));
    if (keys.filter(Boolean).length < 6 && names.length >= 21) keys = COLS.slice();  // unknown headers: assume the 21-column order
    if (!keys.includes('time') || !keys.includes('hr') || !keys.includes('vo2kg')) return [];
    const rows = [];
    for (let i = 2; i < lines.length; i++) {
      const c = splitCsvLine(lines[i]);
      if (c.length < keys.length) continue;
      const r = {}; COLS.forEach(k => { if (k !== 'time') r[k] = null; });
      keys.forEach((k, j) => {
        if (!k) return;
        if (k === 'time') r.t = parseTime(c[j]);
        else { const v = parseFloat(c[j]); r[k] = isNaN(v) ? null : v; }
      });
      if (r.calsMin != null) { if (r.cals == null) r.cals = +(r.calsMin * 60).toFixed(1); }
      delete r.calsMin;
      // fill what the short layout leaves out
      if (r.vo2 != null && r.vo2kg > 0) {
        const kg = r.vo2 / r.vo2kg;
        if (r.vco2 == null && r.vco2kg != null) r.vco2 = +(r.vco2kg * kg).toFixed(0);
        if (r.ve == null && r.veVo2 != null) r.ve = +(r.veVo2 * r.vo2 / 1000).toFixed(2);
      }
      if (r.cals != null) {
        if (r.fat == null && r.fatPct != null) r.fat = +(r.cals * r.fatPct / 100).toFixed(1);
        if (r.cho == null && r.choPct != null) r.cho = +(r.cals * r.choPct / 100).toFixed(1);
      }
      if (!isNaN(r.t)) rows.push(r);
    }
    return rows;
  }

  function rollingMean(arr, key, win) {
    return arr.map((_, i) => {
      let s = 0, n = 0;
      for (let j = Math.max(0, i - win + 1); j <= i; j++) if (arr[j][key] != null) { s += arr[j][key]; n++; }
      return n ? s / n : null;
    });
  }
  function movAvg(vals, w) { // centered
    return vals.map((_, i) => {
      let s = 0, n = 0;
      for (let j = i - w; j <= i + w; j++) if (j >= 0 && j < vals.length && vals[j] != null) { s += vals[j]; n++; }
      return n ? s / n : null;
    });
  }

  // Peak VO2 = highest 3-row (about 45 s) average, reported at the middle row of that window.
  // Checked against KORR's own number on a reference test (within 0.1).
  function findPeak(rows) {
    let bi = -1, bv = -1;
    for (let i = 1; i < rows.length - 1; i++) {
      const v = [rows[i-1], rows[i], rows[i+1]].map(r => r.vo2kg);
      if (v.some(x => x == null)) continue;
      const m = (v[0] + v[1] + v[2]) / 3;
      if (m > bv) { bv = m; bi = i; }
    }
    if (bi < 0) rows.forEach((r, i) => { if (r.vo2kg != null && r.vo2kg > bv) { bv = r.vo2kg; bi = i; } });
    return bi;
  }
  function peakValue(rows, i) {
    if (i < 1 || i >= rows.length - 1) return rows[i].vo2kg;
    return (rows[i-1].vo2kg + rows[i].vo2kg + rows[i+1].vo2kg) / 3;
  }

  // Split the file into ramp test and recovery. Recovery starts at the first row after the peak where
  // VO2 collapses below 70% of peak (treadmill stopped). Rows with no data are dropped.
  function splitPhases(rows) {
    const p = findPeak(rows);
    const pv = peakValue(rows, p);
    let end = rows.length;
    for (let i = p; i < rows.length; i++) if (rows[i].vo2kg == null || rows[i].vo2kg < pv * 0.7) { end = i; break; }
    return { test: rows.slice(0, end), recovery: rows.slice(end), peakIndex: p, peakVo2: pv };
  }

  // Thresholds from the ventilatory curves (draft method, validated on one test; user can override).
  // AeT: nadir of VE/VO2 (3-row smoothing) in the first 70% of the test.
  // AT: first point after AeT from which smoothed VE/VO2 stays at or above VE/VCO2 (curves cross).
  function thresholds(test) {
    const n = test.length;
    const ve1 = movAvg(test.map(r => r.veVo2), 1);
    let aet = -1, v = Infinity;
    for (let i = 3; i < n * 0.7; i++) if (ve1[i] != null && ve1[i] > 0 && ve1[i] < v) { v = ve1[i]; aet = i; }
    const a = movAvg(test.map(r => r.veVo2), 2), b = movAvg(test.map(r => r.veVco2), 2);
    let at = -1;
    for (let i = Math.max(aet + 1, 0); i < n && at < 0; i++) {
      let ok = true;
      for (let j = i; j < n; j++) if (a[j] - b[j] < 0) { ok = false; break; }
      if (ok) at = i;
    }
    const mk = i => i < 0 ? null : { index: i, t: test[i].t, hr: test[i].hr, vo2kg: test[i].vo2kg, speed: test[i].speed, incline: test[i].incline, cals: test[i].cals };
    return { aet: mk(aet), at: mk(at) };
  }

  // Recovery HR as drop from peak HR at +60 s and +120 s after peak VO2.
  function recovery(rows, peakIndex) {
    const pk = rows[peakIndex];
    const hrPeak = pk.hr;
    const at = sec => {
      let best = null;
      for (let i = peakIndex; i < rows.length; i++) {
        const d = Math.abs(rows[i].t - (pk.t + sec));
        if (best == null || d < best.d) best = { d, hr: rows[i].hr };
      }
      return best && best.d <= 10 ? best.hr : null;
    };
    const one = at(60), two = at(120);
    const pct = x => x == null ? null : Math.round((hrPeak - x) / hrPeak * 100);
    return { peakHr: hrPeak, min1: one, min2: two, drop1: one == null ? null : hrPeak - one, drop2: two == null ? null : hrPeak - two, pct1: pct(one), pct2: pct(two) };
  }

  // Quadratic least squares y = a + b x + c x^2
  function polyfit2(xs, ys) {
    const n = xs.length; let s = [0,0,0,0,0], t = [0,0,0];
    for (let i = 0; i < n; i++) {
      const x = xs[i], y = ys[i];
      s[0]++; s[1] += x; s[2] += x*x; s[3] += x*x*x; s[4] += x*x*x*x;
      t[0] += y; t[1] += x*y; t[2] += x*x*y;
    }
    const M = [[s[0],s[1],s[2],t[0]],[s[1],s[2],s[3],t[1]],[s[2],s[3],s[4],t[2]]];
    for (let i = 0; i < 3; i++) {
      let p = i; for (let r = i+1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
      [M[i], M[p]] = [M[p], M[i]];
      for (let r = i+1; r < 3; r++) { const f = M[r][i]/M[i][i]; for (let c = i; c < 4; c++) M[r][c] -= f*M[i][c]; }
    }
    const co = [0,0,0];
    for (let i = 2; i >= 0; i--) { let v = M[i][3]; for (let c = i+1; c < 3; c++) v -= M[i][c]*co[c]; co[i] = v/M[i][i]; }
    return co; // a,b,c
  }
  // x at which a+bx+cx^2 = target, searched over [lo,hi] for the first crossing going up
  function solveFit(co, target, lo, hi) {
    let prev = null;
    for (let x = lo; x <= hi; x += (hi - lo) / 2000) {
      const y = co[0] + co[1]*x + co[2]*x*x;
      if (prev != null && prev.y < target && y >= target) return x;
      prev = { x, y };
    }
    return null;
  }
  // Lactate thresholds: LT1/LT2 where quadratic fit of lactate crosses 2.0 and 4.0 mmol/L (editable).
  // points: [{hr, speed, lactate}] (rest row included is fine)
  function lactateThresholds(points, lt1 = 2.0, lt2 = 4.0) {
    const pts = points.filter(p => p.lactate != null && p.hr != null);
    if (pts.length < 4) return null;
    const out = { lt1: {}, lt2: {} };
    for (const key of ['hr', 'speed']) {
      const P = pts.filter(p => p[key] != null && p[key] > 0);
      if (P.length < 4) continue;
      const xs = P.map(p => p[key]), ys = P.map(p => p.lactate);
      const co = polyfit2(xs, ys), lo = Math.min(...xs), hi = Math.max(...xs);
      out.lt1[key] = solveFit(co, lt1, lo, hi); out.lt2[key] = solveFit(co, lt2, lo, hi);
    }
    return out;
  }

  // Training zones. DRAFT rule derived from one example test. Offsets are editable in the app.
  const DEFAULT_ZONE_RULE = [
    { name: 'Z1', label: 'Recovery', from: ['aet', -18], to: ['aet', -1] },
    { name: 'Z2', label: 'Steady State', from: ['aet', 0], to: ['aet', 27] },
    { name: 'Z3', label: 'Endurance', from: ['aet', 28], to: ['at', -1] },
    { name: 'Z4', label: 'Tempo', from: ['at', 0], to: ['at', 8] },
    { name: 'Z5', label: 'VO2 Max', from: ['at', 9], to: ['at', 17] },
    { name: 'Z6', label: 'Anaerobic Capacity', from: ['at', 18], to: null }
  ];
  function zones(aetHr, atHr, rule = DEFAULT_ZONE_RULE) {
    const base = { aet: aetHr, at: atHr };
    return rule.map(z => ({
      name: z.name, label: z.label,
      lo: Math.round(base[z.from[0]] + z.from[1]),
      hi: z.to ? Math.round(base[z.to[0]] + z.to[1]) : null
    }));
  }

  // Fuel utilization by HR bin (draft). Mean of rows (during the test phase) with HR within +-5 of the bin.
  function fuelTable(test, from = 90, to = 180, step = 10) {
    const out = [];
    for (let hr = from; hr <= to; hr += step) {
      const R = test.filter(r => r.hr != null && Math.abs(r.hr - hr) <= step / 2 && r.cals != null && r.cals > 0);
      if (!R.length) { out.push({ hr, n: 0 }); continue; }
      const m = k => R.reduce((s, r) => s + (r[k] || 0), 0) / R.length;
      const cals = m('cals'), fat = m('fat'), cho = m('cho');
      out.push({ hr, n: R.length, speed: m('speed'), cals, fat, cho, fatPct: fat / cals * 100, choPct: cho / cals * 100, c30: cals * 0.3, c10: cals * 0.1 });
    }
    return out;
  }

  // ---------------------------------------------------------------------------------------------
  // Kristen's method (same rules as the VO2 Terminal's vo2_engine.py, so both reports agree):
  // clean the data, then read each zone boundary as the average heart rate of the samples whose RER
  // sits within +/-0.025 of that boundary's RER target. Fuel mix comes from the Friel RQ table.
  const RQ_TABLE = [[0.70,0,1],[0.71,0.011,0.989],[0.72,0.048,0.952],[0.73,0.084,0.916],[0.74,0.12,0.88],[0.75,0.156,0.844],[0.76,0.192,0.808],[0.77,0.228,0.772],[0.78,0.263,0.737],[0.79,0.299,0.701],
    [0.80,0.334,0.666],[0.81,0.369,0.631],[0.82,0.403,0.597],[0.83,0.438,0.562],[0.84,0.472,0.528],[0.85,0.507,0.493],[0.86,0.541,0.459],[0.87,0.575,0.425],[0.88,0.608,0.392],[0.89,0.642,0.358],
    [0.90,0.675,0.325],[0.91,0.708,0.292],[0.92,0.741,0.259],[0.93,0.774,0.226],[0.94,0.807,0.193],[0.95,0.84,0.16],[0.96,0.872,0.128],[0.97,0.904,0.096],[0.98,0.936,0.064],[0.99,0.968,0.032],[1.0,1,0]];
  const RER_TARGETS = {
    run: { low: 0.75, aet: 0.85, z3: 0.95, z4: 1.00, z5: 1.05, z6: 1.10, ant: 'z4' },
    bike: { low: 0.85, aet: 0.90, z3: 0.95, z4: 1.00, z5: 1.05, z6: 1.10, ant: 'z5' }
  };
  const RER_WINDOW = 0.025, ZONE_NAMES = ['Recovery', 'Steady State', 'Endurance', 'Tempo', 'VO2 Max', 'Anaerobic Capacity'];
  function rqLookup(rer) { let row = RQ_TABLE[0]; for (const r of RQ_TABLE) if (r[0] <= rer + 1e-9) row = r; return { cho: row[1], fat: row[2] }; }
  // Drop opening samples until RER first settles below 0.85, and everything after the athlete stops.
  function kristenClean(rows, bike) {
    const work = r => (bike ? r.watts : r.speed) || 0, notes = [];
    let i = 0;
    while (i < rows.length && !(rows[i].rer != null && rows[i].rer > 0.6 && rows[i].rer < 0.85 && work(rows[i]) > 0)) i++;
    if (i >= rows.length) { i = Math.max(0, rows.findIndex(r => r.t >= 60)); notes.push('RER never dropped below 0.85; dropped the first 60 s instead.'); }
    if (i) notes.push(`Removed ${i} opening sample(s) (0:00-${fmtTime(rows[i - 1].t)}) while breathing/mask settled (RER above 0.85).`);
    let mw = 0, mv = 0, j = i;
    while (j < rows.length) {
      const w = work(rows[j]), v = rows[j].vo2kg || 0;
      if (j > i) {
        if (w < mw * 0.9 - 0.05) break;
        // a sudden jump = the machine was moved after the test. Bike stages step up by 25-50 W, which is far more than 25% at low watts.
        if (mw && w > mw * 1.25 + (bike ? 50 : 0.5)) break;
        if (mv && v < mv * 0.5) break;
      }
      mw = Math.max(mw, w); mv = Math.max(mv, v); j++;
    }
    if (j < rows.length) notes.push(`Removed ${rows.length - j} sample(s) after ${fmtTime(rows[j - 1].t)} (end of test / recovery - not exercise data).`);
    return { kept: rows.slice(i, j), notes, start: i, end: j };
  }
  // opts: { bike, lt2Hr (lactate LT2 heart rate, if any), keep (function row -> false to leave a row out by hand) }
  function kristen(rows, opts = {}) {
    const bike = !!opts.bike, T = RER_TARGETS[bike ? 'bike' : 'run'], work = r => (bike ? r.watts : r.speed) || 0;
    const cl = kristenClean(rows, bike), notes = cl.notes.slice(), review = [];
    let kept = cl.kept;
    if (opts.keep) { const b = kept.length; kept = kept.filter(opts.keep); if (kept.length !== b) notes.push(`Left out ${b - kept.length} sample(s) by hand.`); }
    if (kept.length < 10) review.push('Very little usable data after cleaning - check the file.');
    if (!kept.some(r => r.hr != null)) return { kept, notes, review, zones: [], bins: [], th: {}, aet: null, ant: null };
    // fuel rows: 10-bpm heart rate bins, at least two samples each
    const groups = {}; kept.forEach(r => { if (r.hr == null) return; const b = Math.floor(r.hr / 10) * 10; (groups[b] = groups[b] || []).push(r); });
    let bins = Object.keys(groups).map(Number).sort((a, b) => a - b).map(b => {
      const rs = groups[b], avg = f => { const v = rs.map(f).filter(x => x != null); return v.reduce((a, x) => a + x, 0) / Math.max(1, v.length); };
      const rer = avg(r => r.rer), cal = avg(r => r.cals), q = rqLookup(rer);
      return { hr: b, n: rs.length, speed: avg(r => bike ? r.watts : r.speed), cals: cal, rer, fatPct: q.fat * 100, choPct: q.cho * 100, fat: cal * 0.95 * q.fat, cho: cal * 0.95 * q.cho, c30: cal * 0.3, c10: cal * 0.1 };
    });
    const dropped = bins.filter(b => b.n < 2).map(b => b.hr); bins = bins.filter(b => b.n >= 2);
    if (dropped.length) notes.push(`Left out HR row(s) ${dropped.join(', ')} from the fuel table (only one sample).`);
    // zone boundaries
    const win = target => { const rs = kept.filter(r => r.rer != null && r.rer >= target - RER_WINDOW - 1e-9 && r.rer <= target + RER_WINDOW + 1e-9 && r.hr != null); return { hr: rs.length ? rs.reduce((a, r) => a + r.hr, 0) / rs.length : null, n: rs.length, rs }; };
    const order = ['low', 'aet', 'z3', 'z4', 'z5', 'z6'], th = {};
    order.forEach(k => { const w = win(T[k]); th[k] = { target: T[k], hr: w.hr, n: w.n }; });
    const hrs = kept.filter(r => r.hr != null).map(r => r.hr), maxHr = Math.max(...hrs), maxWork = Math.max(...kept.map(work));
    const finalStart = Math.max(0, ...kept.filter(r => work(r) < maxWork - 0.05).map(r => r.t));
    const late = k => th[k].hr != null && win(T[k]).rs.every(r => r.t >= finalStart);
    const trajectory = target => {
      const pts = kept.filter(r => r.rer && r.hr).map(r => [r.rer, r.hr]);
      if (pts.length < 6) return maxHr - 2;
      const top = pts.slice(Math.floor(pts.length * 0.6)), n = top.length, mx = top.reduce((a, p) => a + p[0], 0) / n, my = top.reduce((a, p) => a + p[1], 0) / n;
      const sxx = top.reduce((a, p) => a + (p[0] - mx) ** 2, 0) || 1e-9, slope = top.reduce((a, p) => a + (p[0] - mx) * (p[1] - my), 0) / sxx;
      const est = slope > 0 ? my + slope * (target - mx) : maxHr - 2;
      return Math.max(Math.min(est, maxHr - 1), Math.min(...top.map(p => p[1])));
    };
    const ak = T.ant;
    if (th[ak].hr == null || late(ak) || th[ak].n < 2) {
      if (opts.lt2Hr) Object.assign(th[ak], { hr: +opts.lt2Hr, n: 0, fallback: 'lactate LT2 (RER only reached the target at the very end)' });
      else Object.assign(th[ak], { hr: trajectory(T[ak]), n: 0, fallback: 'HR trajectory (RER only reached the target at the very end)' });
    }
    ['z5', 'z6'].forEach(k => { if (th[k].hr == null || th[k].n < 2 || (late(k) && k === 'z5' && th[k].n < 3)) Object.assign(th[k], { hr: null, n: 0 }); });
    if (th.z6.hr == null) Object.assign(th.z6, { hr: maxHr - 0.5, fallback: 'max HR (RER never reached 1.10)' });
    if (th.z5.hr == null) { const lo = bike ? th[ak].hr : th.z4.hr, top = th.z6.hr; Object.assign(th.z5, { hr: lo ? lo + 0.85 * (top - lo) : top - 2, fallback: 'HR trajectory between Z4 and max (RER never reached 1.05)' }); }
    if (th.low.hr == null) Object.assign(th.low, { hr: kept[0].hr, n: 0, fallback: 'first clean sample' });
    ['aet', 'z4'].forEach(k => { if (th[k].hr == null) review.push(`No samples near RER ${T[k]} for the ${k.toUpperCase()} boundary - set it by hand.`); });
    if (!bike && th.aet.hr && th.z4.hr && !(th.aet.hr < (th.z3.hr || 0) && (th.z3.hr || 0) < th.z4.hr)) Object.assign(th.z3, { hr: th.aet.hr + 0.72 * (th.z4.hr - th.aet.hr), fallback: 'placed between AeT and AnT' });
    order.forEach(k => { th[k].bpm = th[k].hr != null ? Math.floor(th[k].hr) : null; });
    if (opts.aetHr) { th.aet.bpm = Math.round(+opts.aetHr); th.aet.fallback = 'set by hand'; }
    if (opts.antHr) { th[ak].bpm = Math.round(+opts.antHr); th[ak].fallback = 'set by hand'; }
    for (let i = 0; i < order.length - 1; i++) { const a = th[order[i]], b = th[order[i + 1]]; if (a.bpm && b.bpm && b.bpm <= a.bpm) b.bpm = a.bpm + 1; }
    if (th.z6.bpm && th.z6.bpm > maxHr + 1) review.push(`Zone 6 starts above the max HR seen (${Math.round(maxHr)}) - check the top zones.`);
    const b = order.map(k => th[k].bpm);
    const zones = b.some(x => x == null) ? [] : [[b[0], b[1] - 1], [b[1], b[2] - 1], [b[2], b[3] - 1], [b[3], b[4] - 1], [b[4], b[5]], [b[5] + 1, null]].map((z, i) => ({ name: 'Z' + (i + 1), label: ZONE_NAMES[i], lo: z[0], hi: z[1] }));
    return { kept, notes, review, th, zones, bins, aet: th.aet.bpm, ant: th[ak].bpm, antKey: ak, maxHr, maxWork, peakRer: Math.max(...kept.filter(r => r.rer).map(r => r.rer)) };
  }

  // Fitness level standards from Kristen's SSL workbooks (mL/kg/min). Each list = lower bound of
  // Low, Fair, Good, Excellent, Superior. "Superior >49.4" is stored as 49.5. VO2 is rounded to 0.1 first.
  const STANDARDS = {
    male: {
      '0-19': [35.0, 38.4, 45.2, 51.0, 56.0], '20-29': [33.0, 36.5, 42.5, 46.5, 52.5], '30-39': [31.5, 35.5, 41.0, 45.0, 49.5],
      '40-49': [30.2, 33.6, 39.0, 43.8, 48.1], '50-59': [26.1, 31.0, 35.8, 41.0, 45.4], '60-150': [20.5, 26.1, 32.3, 36.5, 44.3]
    },
    female: {
      '0-19': [25.0, 31.0, 35.0, 39.0, 42.0], '20-29': [23.6, 29.0, 33.0, 37.0, 41.1], '30-39': [22.8, 27.0, 31.5, 35.7, 40.1],
      '40-49': [21.0, 24.5, 29.0, 32.9, 37.0], '50-59': [20.2, 22.8, 27.0, 31.5, 35.8], '60-150': [17.5, 20.2, 24.5, 30.3, 31.5]
    }
  };
  const LEVELS = ['Very Low', 'Low', 'Fair', 'Good', 'Excellent', 'Superior'];
  function fitnessLevel(vo2, sex, age, standards = STANDARDS) {
    const brackets = standards[sex];
    if (!brackets || vo2 == null) return null;
    const v = Math.round(vo2 * 10) / 10;
    for (const k of Object.keys(brackets)) {
      const [a, b] = k.split('-').map(Number);
      if (age >= a && age <= b) {
        const cuts = brackets[k]; let i = 0;
        while (i < cuts.length && v >= cuts[i]) i++;
        return LEVELS[i];
      }
    }
    return null;
  }

  // Pre-test readiness check against editable limits
  const DEFAULT_LIMITS = { restHr: 70, restVo2: 10, restLactate: 2 };
  function pretestCheck(pre, limits = DEFAULT_LIMITS) {
    const items = [
      { key: 'restHr', label: 'Resting HR', unit: 'bpm', value: pre.restHr, limit: limits.restHr },
      { key: 'restVo2', label: 'Resting VO2', unit: 'mL/kg/min', value: pre.restVo2, limit: limits.restVo2 },
      { key: 'restLactate', label: 'Resting lactate', unit: 'mmol/L', value: pre.restLactate, limit: limits.restLactate }
    ];
    return items.map(i => ({ ...i, status: i.value == null || i.value === '' ? 'missing' : (+i.value < i.limit ? 'ok' : 'high') }));
  }

  // Cleanup: returns {rows, notes}. Options: trimStart (sec), trimEnd (sec or null), autoTrimToPeak, exclude (set of times).
  function cleanRows(rows, opts = {}) {
    let out = rows.slice(); const notes = [];
    if (opts.dropZeroRows !== false) {
      const before = out.length;
      const pk = findPeak(out);
      out = out.filter((r, i) => i <= pk || (r.vo2kg != null && r.vo2kg > 0));
      if (out.length !== before) notes.push(`Removed ${before - out.length} empty rows after recovery`);
    }
    if (opts.trimStart > 0) { const b = out.length; out = out.filter(r => r.t >= opts.trimStart); notes.push(`Trimmed ${b - out.length} rows from start`); }
    if (opts.trimEnd != null) { const b = out.length; out = out.filter(r => r.t <= opts.trimEnd); notes.push(`Trimmed ${b - out.length} rows from end`); }
    if (opts.exclude && opts.exclude.length) { const s = new Set(opts.exclude); const b = out.length; out = out.filter(r => !s.has(r.t)); notes.push(`Excluded ${b - out.length} rows`); }
    return { rows: out, notes };
  }

  // Protocols. Defaults confirmed from SSL data: run 3.2 mph +0.7 per 2-min stage at 1%.
  function makeStages(p) {
    const stages = [];
    for (let i = 0; i < p.stageCount; i++) {
      const s = { n: i + 1, startSec: i * p.stageSec, endSec: (i + 1) * p.stageSec };
      if (p.mode === 'run') { s.speed = +(p.startSpeed + i * p.speedStep).toFixed(1); s.incline = p.incline + i * (p.inclineStep || 0); }
      else { s.watts = p.startWatts + i * p.wattStep; }
      stages.push(s);
    }
    return stages;
  }
  const PROTOCOLS = {
    runMax: { id: 'runMax', name: 'VO2 Max - Run', mode: 'run', lactate: false, startSpeed: 3.2, speedStep: 0.7, incline: 1, inclineStep: 0, stageSec: 120, stageCount: 11 },
    runLac: { id: 'runLac', name: 'VO2 Max + Lactate - Run', mode: 'run', lactate: true, startSpeed: 3.2, speedStep: 0.7, incline: 1, inclineStep: 0, stageSec: 120, stageCount: 11 },
    bikeMax: { id: 'bikeMax', name: 'VO2 Max - Bike', mode: 'bike', lactate: false, startWatts: 75, wattStep: 25, stageSec: 120, stageCount: 14 },
    bikeLac: { id: 'bikeLac', name: 'VO2 Max + Lactate - Bike', mode: 'bike', lactate: true, startWatts: 75, wattStep: 25, stageSec: 180, stageCount: 12 }
  };

  const api = { kristen, kristenClean, rqLookup, RER_TARGETS, parseKorrCsv, parseTime, fmtTime, findPeak, peakValue, splitPhases, thresholds, recovery, polyfit2, lactateThresholds, zones, DEFAULT_ZONE_RULE, fuelTable, fitnessLevel, STANDARDS, LEVELS, pretestCheck, DEFAULT_LIMITS, cleanRows, makeStages, PROTOCOLS, rollingMean, movAvg, COLS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.VO2 = api;
})(typeof window !== 'undefined' ? window : globalThis);
