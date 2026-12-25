// Run: node --test tests/*.test.js     (made-up data from the simulator)
const test = require('node:test'), assert = require('node:assert/strict'), { execFileSync } = require('child_process'), path = require('path');
const A = require('../src/analysis.js');
const py = `import sys,json,random;sys.path.insert(0,sys.argv[1]);random.seed(4)
from cc_sim import Simulator
s=Simulator();s.start(json.loads(sys.argv[2]),{'age':36,'vo2max':50,'hrrest':62,'weightKg':77},1)
with s.lock: s.real_last-=float(sys.argv[3]); s._advance()
s.stop()
with s.lock: s.real_last-=200; s._advance()
print(json.dumps(s.korr_rows()))`;
const sim = (P, sec) => JSON.parse(execFileSync('python3', ['-c', py, path.join(__dirname, '../server'), JSON.stringify(P), String(sec)]));

test('run test: every stage is kept, recovery is cut, six zones in order', () => {
  const K = A.kristen(sim(A.PROTOCOLS.runMax, 1080), { bike: false }); assert.ok(K.kept.length >= 68, 'kept ' + K.kept.length); assert.ok(K.kept.at(-1).t <= 1080);
  assert.equal(K.zones.length, 6); K.zones.slice(1).forEach((z, i) => assert.ok(z.lo >= K.zones[i].lo)); assert.ok(K.aet < K.ant);
});
for (const [start, step] of [[75, 25], [50, 25], [50, 50], [100, 30]]) test(`bike test from ${start} W by ${step} W: keeps every stage`, () => {
  const P = { ...A.PROTOCOLS.bikeMax, startWatts: start, wattStep: step }, sec = step === 50 ? 720 : 1200, rows = sim(P, sec), K = A.kristen(rows, { bike: true });
  assert.ok(rows.some(r => r.watts > start), 'watts are in the recording'); assert.ok(K.kept.length >= sec / 15 - 6, 'kept ' + K.kept.length + ' of ' + sec / 15);
  assert.equal(K.zones.length, 6); assert.ok(Math.abs(K.maxWork - (start + step * (sec / 120 - 1))) < 5);
});
test('all protocol presets make sensible stages', () => {
  Object.values(A.PROTOCOLS).forEach(P => { const s = A.makeStages(P); assert.equal(s.length, P.stageCount); s.forEach((x, i) => assert.equal(x.startSec, i * P.stageSec)); });
  assert.equal(A.makeStages(A.PROTOCOLS.runMax)[1].speed, 3.9);
});
