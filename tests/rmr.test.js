// Run: node --test tests/      (all numbers here are made up)
const test = require('node:test'), assert = require('node:assert/strict'), { execFileSync } = require('child_process'), path = require('path');
const M = require('../src/rmr.js');
// rows every 15 s; f(t) gives the row's values
const make = (min, f) => Array.from({ length: min * 4 }, (_, i) => { const t = (i + 1) * 15; return Object.assign({ t, vo2: 250, vco2: 205, rr: 13, hr: 60 }, f && f(t, i)); });
const wob = (base, pct, i) => base * (1 + (i % 2 ? 1 : -1) * pct / 100);   // varies by exactly pct
const firstStop = (rows, mode) => { for (let i = 1; i <= rows.length; i++) { const l = M.live(rows.slice(0, i), mode); if (l.stop) return l; } return null; };

test('Weir and Mifflin by hand', () => {
  assert.equal(Math.round(M.weir(250, 205)), Math.round((3.941 * 0.250 + 1.106 * 0.205) * 1440));
  assert.equal(M.mifflin({ weightKg: 80, heightCm: 180, age: 40, sex: 'male' }), 1730);
  assert.equal(M.mifflin({ weightKg: 60, heightCm: 165, age: 30, sex: 'female' }), 1320);
  assert.equal(M.mifflin({ weightKg: '', heightCm: 165, age: 30, sex: 'female' }), null);
});
test('Quick stops at 10:00 for a calm client, never sooner', () => {
  const s = firstStop(make(20, (t, i) => ({ vo2: wob(250, 5, i), vco2: wob(205, 5, i) })), 'quick');
  assert.equal(s.t, 600); assert.equal(s.why, 'steady'); assert.equal(s.steadySec, 300);
});
test('a wild first 5 minutes does not count against the client', () => {
  assert.equal(firstStop(make(20, (t, i) => t <= 300 ? { vo2: wob(400, 60, i) } : {}), 'quick').t, 600);
});
test('restless until minute 11: Quick waits for 5 clean minutes', () => {
  const s = firstStop(make(20, (t, i) => t <= 660 ? { vo2: wob(250, 30, i), vco2: wob(205, 30, i) } : {}), 'quick');
  assert.ok(s.t > 660 && s.t <= 960, 'stopped at ' + s.t); assert.equal(s.why, 'steady'); assert.ok(s.now.cvVo2 <= 10);
});
test('never steady: runs to the 20-minute cap and says repeat', () => {
  const rows = make(20, (t, i) => ({ vo2: wob(250, 20, i), vco2: wob(205, 20, i) })), s = firstStop(rows, 'quick');
  assert.equal(s.t, 1200); assert.equal(s.why, 'cap'); const v = M.verdict(rows); assert.equal(v.ok, false); assert.equal(v.kcal, null); assert.match(v.fails[0], /Never got steady/);
});
test('the 10% line: 10 passes, 10.5 does not; CO2 counts too', () => {
  assert.equal(M.verdict(make(12, (t, i) => ({ vo2: wob(250, 10, i) }))).ok, true);
  assert.equal(M.verdict(make(12, (t, i) => ({ vo2: wob(250, 10.5, i) }))).ok, false);
  assert.equal(M.verdict(make(12, (t, i) => ({ vco2: wob(205, 12, i) }))).ok, false);
});
test('Full 20 never stops early and uses the calmest 5 minutes', () => {
  const rows = make(20, (t, i) => t > 720 && t <= 1020 ? { vo2: 240, vco2: 197 } : { vo2: wob(300, 8, i), vco2: wob(246, 8, i) });
  assert.equal(firstStop(rows, 'full').t, 1200); const v = M.verdict(rows); assert.equal(v.window.from, 735); assert.equal(v.window.to, 1020); assert.equal(v.kcal, Math.round(M.weir(240, 197)));
});
test('Quick keeps going when the breathing, RER or heart rate is off', () => {
  assert.equal(firstStop(make(20, () => ({ rr: 3 })), 'quick').why, 'cap'); assert.equal(M.live(make(11, () => ({ rr: 3 }))).reason, 'breathing');
  assert.equal(firstStop(make(20, () => ({ vco2: 265 })), 'quick').why, 'cap'); assert.equal(M.live(make(11, () => ({ vco2: 265 }))).reason, 'rer');
  assert.equal(M.live(make(10, t => ({ hr: 55 + t / 20 }))).reason, 'heart'); assert.equal(M.live(make(10, t => ({ hr: 55 + t / 20 }))).stop, false);
});
test('no strap: the test still works and says so', () => {
  const rows = make(10, () => ({ hr: null })); assert.equal(M.live(rows).stop, true); assert.match(M.verdict(rows).cautions.join(), /No heart rate/);
});
test('air leak and missing nose clip are repeats even when steady', () => {
  assert.match(M.verdict(make(12, () => ({ rr: 3 }))).fails.join(), /leaking/); assert.match(M.verdict(make(12), { pre: { noseClip: false } }).fails.join(), /nose clip/i);
  assert.equal(M.verdict(make(12), { pre: { caffeine: false } }).ok, true); assert.match(M.verdict(make(12), { pre: { caffeine: false } }).cautions.join(), /caffeine/);
});
test('RER limits', () => {
  assert.equal(M.verdict(make(12, () => ({ vco2: 250 * 0.6 }))).ok, false); assert.equal(M.verdict(make(12, () => ({ vco2: 250 * 1.35 }))).ok, false);
  assert.match(M.verdict(make(12, () => ({ vco2: 250 * 0.95 }))).cautions.join(), /high for someone fasted/); assert.equal(M.verdict(make(12, () => ({ vco2: 250 * 0.85 }))).cautions.length, 0);
});
test('stopped too soon, hose off, and empty tests do not crash or pass', () => {
  for (const m of [0, 1, 5, 9]) { const v = M.verdict(make(m)); assert.equal(v.ok, false); assert.equal(v.kcal, null); M.live(make(m)); }
  assert.equal(firstStop(make(10, t => t > 420 && t <= 480 ? { vo2: 0, vco2: 0 } : {}), 'quick'), null);     // hose out for a minute
  assert.equal(firstStop(make(10).filter(r => r.t < 420 || r.t > 510), 'quick'), null);                         // rows missing
});
test('far from the formula is a warning, not a fail', () => {
  const v = M.verdict(make(12), { person: { weightKg: 120, heightCm: 190, age: 25, sex: 'male' } }); assert.equal(v.ok, true); assert.match(v.cautions.join(), /below what the formula expects/);
});
test("reads KORR's RMR export and leaves VO2 max exports alone", () => {
  const head = '"Time","Tidal Volume","Respiratory Rate","VO2","VO2","VO2","VE/VO2","VE","FeO2","VCO2","VCO2","VCO2","VE/VCO2","FeCO2","VO2/breath","VCO2/breath","RER"\r\n"min:sec","mL","breaths / min","mL","mL/min","mL/kg/min","","L/min","%","mL","mL/min","mL/kg/min","","%","mL/breath","mL/breath",""\r\n';
  const body = Array.from({ length: 41 }, (_, i) => { const t = i ? i * 15 - 1 : 0; return `"${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}","500","12.5","62","${i % 2 ? 245 : 255}","3.1","25","6.2","16.3","51","${i % 2 ? 200 : 210}","2.6","30","3.8","20","16","0.82"`; }).join('\r\n');
  const rows = M.parseRmrCsv(head + body); assert.equal(rows.length, 41); assert.deepEqual([rows[1].t, rows[1].vo2, rows[1].vco2, rows[1].rr, rows[1].hr], [14, 245, 200, 12.5, null]);
  assert.equal(M.live(rows).stop, true); assert.equal(M.verdict(rows).ok, true);
  assert.deepEqual(M.parseRmrCsv('"Time","HR","Speed","VO2","VCO2"\n"min:sec","BPM","MPH","mL/min","mL/min"\n"0:15","90","3.2","900","700"'), []);
});
test('simulator: four kinds of client, five runs each', () => {
  const py = `import sys,json,random;sys.path.insert(0,sys.argv[1])
from cc_sim import Simulator
out={}
for k in ('calm','restless','never','leak'):
  out[k]=[]
  for seed in range(5):
    random.seed(seed);s=Simulator();s.start_rmr({'weightKg':75,'hrrest':58},k,1)
    with s.lock: s.real_last-=1201; s._advance()
    out[k].append(s.samples)
print(json.dumps(out))`;
  const o = JSON.parse(execFileSync('python3', ['-c', py, path.join(__dirname, '../server')], { maxBuffer: 1e8 })), run = k => o[k].map(x => { const rows = M.toRows(x); return { rows: rows.length, stop: firstStop(rows, 'quick'), v: M.verdict(rows) }; });
  run('calm').forEach(r => { assert.ok(r.rows >= 79); assert.equal(r.stop.why, 'steady'); assert.ok(r.stop.t <= 780, 'calm stopped at ' + r.stop.t); assert.equal(r.v.ok, true); });
  run('restless').forEach(r => { assert.equal(r.stop.why, 'steady'); assert.ok(r.stop.t > 700); });
  run('never').forEach(r => { assert.equal(r.stop.why, 'cap'); assert.equal(r.v.ok, false); });
  run('leak').forEach(r => { assert.equal(r.v.ok, false); assert.match(r.v.fails.join(), /leaking/); });
});
