// Resting metabolic rate (RMR) measuring rules. Pure functions, no DOM. Works in browser and Node.
// NOT shown in the app yet: the screens are still being picked. See docs/2026-12-24-rmr-rules.md for where each rule comes from.
(function (root) {
  const R = {
    settleSec: 300,       // the first 5 minutes never count
    windowSec: 300,       // then 5 steady minutes are needed
    maxCv: 10,            // VO2 and VCO2 may each vary by 10% or less
    capSec: 1200,         // 20 minutes: the cap for Quick, the length of Full
    rerStop: [0.70, 1.00],// Quick only stops itself inside this range
    rerOk: [0.67, 0.90],  // normal when fasted
    rerError: [0.67, 1.30],// outside this is a measuring error
    breaths: [8, 20],     // normal resting breaths per minute; very few = air is leaking past the sensor
    hrRise: 5,            // heart rate may climb this many bpm across the 5 minutes
    predictedPct: 20,     // more than this away from the formula is a warning, never a fail
    rowSlack: 2           // KORR stamps its 15-second rows 0:14, 0:29 ... so allow 2 s
  };
  const nums = a => a.filter(x => x != null && !isNaN(x));
  const mean = a => { const v = nums(a); return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null; };
  function cv(a) { const v = nums(a), m = mean(v); if (v.length < 2 || !m) return null; return Math.sqrt(v.reduce((s, x) => s + (x - m) ** 2, 0) / v.length) / m * 100; }
  // Weir equation (no urine nitrogen): VO2 and VCO2 in mL/min -> kcal/day
  const weir = (vo2, vco2) => 1.44 * (3.941 * vo2 + 1.106 * vco2);
  // Mifflin-St Jeor: the number the formula expects for this person
  function mifflin(p) {
    if (!p || !(+p.weightKg > 0) || !(+p.heightCm > 0) || !(+p.age > 0) || !/^(fe)?male$/.test(p.sex || '')) return null;
    return Math.round(10 * p.weightKg + 6.25 * p.heightCm - 5 * p.age + (p.sex === 'male' ? 5 : -161));
  }

  // KORR's RMR export: 17 columns, one row every 15 s, no heart rate and no speed.
  function parseRmrCsv(text) {
    const lines = String(text).replace(/^\uFEFF/, '').split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 3) return [];
    const cut = l => (l.match(/("([^"]|"")*"|[^,]*)(,|$)/g) || []).map(x => x.replace(/,$/, '').replace(/^"|"$/g, '').trim());
    const names = cut(lines[0]).map(x => x.toLowerCase()), units = cut(lines[1]).map(x => x.toLowerCase().replace(/\s+/g, ''));
    const col = (n, u) => names.findIndex((x, i) => x === n && (u == null || units[i] === u));
    const c = { t: col('time'), vt: col('tidal volume'), rr: col('respiratory rate'), vo2: col('vo2', 'ml/min'), vco2: col('vco2', 'ml/min'), ve: col('ve'), rer: col('rer'), hr: col('hr') };
    if (c.t < 0 || c.vo2 < 0 || c.vco2 < 0 || names.includes('speed') || names.includes('resistance')) return [];
    const out = [];
    for (const l of lines.slice(2)) {
      const f = cut(l), m = /^(\d+):(\d{1,2})$/.exec(f[c.t] || ''); if (!m) continue;
      const g = k => { if (c[k] < 0) return null; const v = parseFloat(f[c[k]]); return isNaN(v) ? null : v; };
      out.push({ t: +m[1] * 60 + +m[2], vo2: g('vo2'), vco2: g('vco2'), rr: g('rr'), vt: g('vt'), ve: g('ve'), rer: g('rer'), hr: g('hr') });
    }
    return out;
  }
  // Average one-second samples into the same 15-second rows KORR writes, so the 10% rule means the same thing live and from a file.
  function toRows(samples, sec = 15) {
    const g = new Map();
    samples.forEach(s => { const k = Math.ceil(s.t / sec) * sec; if (!g.has(k)) g.set(k, []); g.get(k).push(s); });
    return [...g].sort((a, b) => a[0] - b[0]).filter(([, a], i, all) => i < all.length - 1 || a.length >= sec * 0.8)
      .map(([t, a]) => { const r = { t }; ['vo2', 'vco2', 'rr', 'vt', 've', 'hr'].forEach(k => { r[k] = mean(a.map(x => x[k])); }); return r; });
  }

  function stats(rows) {
    const vo2 = mean(rows.map(r => r.vo2)), vco2 = mean(rows.map(r => r.vco2)), hr = rows.filter(r => r.hr > 0), k = Math.max(1, Math.round(hr.length / 5));
    return {
      from: rows[0].t, to: rows[rows.length - 1].t, n: rows.length, vo2, vco2, cvVo2: cv(rows.map(r => r.vo2)), cvVco2: cv(rows.map(r => r.vco2)),
      rer: vo2 ? vco2 / vo2 : null, rr: mean(rows.map(r => r.rr)), hr: hr.length ? mean(hr.map(r => r.hr)) : null,
      hrRise: hr.length >= 10 ? mean(hr.slice(-k).map(r => r.hr)) - mean(hr.slice(0, k).map(r => r.hr)) : null,   // last minute minus first minute
      kcal: vo2 ? weir(vo2, vco2) : null
    };
  }
  // The 5 minutes ending at row i, or null when they would reach into the settling time or have holes in them.
  function windowEnding(rows, i) {
    const end = rows[i].t, w = [];
    for (let j = i; j >= 0 && rows[j].t > end - R.windowSec + R.rowSlack; j--) w.unshift(rows[j]);
    if (!w.length || w[0].t < R.settleSec - R.rowSlack || end < R.settleSec + R.windowSec - R.rowSlack) return null;   // never before 10:00
    const step = w.length > 1 ? (w[w.length - 1].t - w[0].t) / (w.length - 1) : 15;
    if (w[w.length - 1].t - w[0].t + step < R.windowSec - step / 2) return null;                       // not 5 full minutes yet
    if (w.some((r, k) => k && r.t - w[k - 1].t > 32) || w.filter(r => r.vo2 > 0 && r.vco2 > 0).length < w.length * 0.9) return null;  // mask or hose off
    return stats(w);
  }
  const spread = s => s.cvVo2 == null || s.cvVco2 == null ? Infinity : Math.max(s.cvVo2, s.cvVco2);
  const steady = s => spread(s) <= R.maxCv;
  const between = (x, [a, b]) => x != null && x >= a && x <= b;
  const breathOk = s => s.rr == null || between(s.rr, R.breaths);
  const hrOk = s => s.hrRise == null || s.hrRise <= R.hrRise;
  // Quick stops itself only when everything about the last 5 minutes is right, not just the steadiness.
  const canStop = s => steady(s) && between(s.rer, R.rerStop) && breathOk(s) && hrOk(s);
  function best(rows) { let b = null; rows.forEach((_, i) => { const s = windowEnding(rows, i); if (s && (!b || spread(s) < spread(b))) b = s; }); return b; }

  // What the screen shows while a test runs. mode: 'quick' | 'full'.
  function live(rows, mode = 'quick') {
    const last = rows.length ? rows[rows.length - 1].t : 0, out = { t: last, mode, light: 'blue', stop: false, reason: '', now: null, steadySec: 0 };
    if (!rows.length || last < R.settleSec - R.rowSlack) { out.phase = 'settling'; out.left = R.settleSec - last; return out; }
    // how much of the time since minute 5 is already steady, counted back from now (fills the ring)
    for (let i = rows.length - 1, w = []; i >= 0 && rows[i].t >= R.settleSec - R.rowSlack; i--) { w.unshift(rows[i]); if (w.length >= 4 && steady(stats(w))) out.steadySec = Math.min(R.windowSec, last - w[0].t + 15); if (last - rows[i].t >= R.windowSec) break; }
    const s = windowEnding(rows, rows.length - 1); out.now = s; out.phase = 'measuring'; out.left = Math.max(0, R.capSec - last);
    out.light = s ? (canStop(s) ? 'green' : spread(s) <= R.maxCv * 1.5 ? 'yellow' : 'red') : 'yellow';
    if (s && steady(s) && !canStop(s)) { out.light = 'yellow'; out.reason = !breathOk(s) ? 'breathing' : !hrOk(s) ? 'heart' : 'rer'; }
    const capped = last >= R.capSec - R.rowSlack;
    if (mode === 'quick' && s && canStop(s)) Object.assign(out, { phase: 'done', stop: true, why: 'steady' });
    else if (capped) Object.assign(out, { phase: 'done', stop: true, why: 'cap' });
    return out;
  }

  // The checklist before the test. true = done, false = not done, empty = not answered. Only the nose clip fails a test by itself.
  const CHECKS = [
    { k: 'noseClip', label: 'Nose clip on', fail: true }, { k: 'fasted', label: 'No food for 7 hours' }, { k: 'caffeine', label: 'No caffeine for 4 hours' },
    { k: 'nicotine', label: 'No nicotine for 2 hours 20 minutes' }, { k: 'exercise', label: 'No hard exercise for 12 to 48 hours' }, { k: 'rested', label: 'Rested 20 to 30 minutes' },
    { k: 'lying', label: 'Lying down' }, { k: 'room', label: 'Room 72 to 77 F, or a blanket' }
  ];
  // Final answer for a finished test: good or repeat, with the reasons in plain words.
  function verdict(rows, { pre = {}, person = null } = {}) {
    const fails = [], cautions = [], w = best(rows);
    if (pre.noseClip === false) fails.push('The nose clip was off, so air got away without being measured.');
    if (!w) fails.push('There are not 5 unbroken minutes after the first 5. Keep the test going for at least 10 minutes.');
    else {
      if (!steady(w)) fails.push(`Never got steady: even the calmest 5 minutes varied ${Math.round(spread(w))}% (10% or less is needed).`);
      if (w.rr != null && w.rr < R.breaths[0]) fails.push(`Only ${Math.round(w.rr)} breaths a minute were seen (8 to 20 is normal), so air was probably leaking.`);
      else if (w.rr != null && w.rr > R.breaths[1]) cautions.push(`Breathing was fast (${Math.round(w.rr)} a minute), which can push the number up.`);
      if (!between(w.rer, R.rerError)) fails.push(`RER was ${w.rer == null ? 'missing' : w.rer.toFixed(2)}, which points to a measuring error.`);
      else if (w.rer > R.rerOk[1]) cautions.push(`RER was ${w.rer.toFixed(2)}, high for someone fasted. Think about repeating it.`);
      if (!hrOk(w)) cautions.push(`Heart rate climbed ${Math.round(w.hrRise)} bpm, so the client may not have been resting.`);
      if (w.hr == null) cautions.push('No heart rate was recorded.');
    }
    CHECKS.forEach(c => { if (!c.fail && pre[c.k] === false) cautions.push(`Before the test: "${c.label}" was not met.`); });
    const predicted = mifflin(person), kcal = w && !fails.length ? Math.round(w.kcal) : null;
    if (kcal && predicted && Math.abs(kcal - predicted) / predicted * 100 > R.predictedPct) cautions.push(`This is ${Math.round(Math.abs(kcal - predicted) / predicted * 100)}% ${kcal > predicted ? 'above' : 'below'} what the formula expects.`);
    const mix = kcal ? Math.min(1, Math.max(0, (w.rer - 0.70) / 0.30)) : null;
    return {
      ok: !fails.length, fails, cautions, window: w, kcal, predicted, fatPct: mix == null ? null : Math.round((1 - mix) * 100), choPct: mix == null ? null : Math.round(mix * 100),
      days: kcal ? [['Mostly sitting', 1.2], ['Lightly active', 1.375], ['Moderately active', 1.55], ['Very active', 1.725]].map(([name, f]) => ({ name, kcal: Math.round(kcal * f / 10) * 10 })) : []
    };
  }

  const api = { RULES: R, CHECKS, cv, weir, mifflin, parseRmrCsv, toRows, stats, best, live, verdict };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.RMR = api;
})(typeof window !== 'undefined' ? window : globalThis);
