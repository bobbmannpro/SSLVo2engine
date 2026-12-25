"""Simulated CardioCoach for rehearsing tests without the real device.

Physiology is a simple, plausible model (not a real person):
- VO2 demand from the ACSM running/walking equations (or ACSM cycling for watts), with ~30 s on-kinetics,
  capped by the chosen VO2 max (soft plateau).
- HR follows %VO2max with lag; RER rises from ~0.80 to ~1.12; VE/VCO2 and VE/VO2 shaped so the
  aerobic (VE/VO2 low point ~55%) and anaerobic (curves cross ~85%) thresholds appear.
- After "stop", recovery: VO2 and HR fall off exponentially.
Output: one sample per simulated second (live view) and KORR-style rows averaged every 15 s.
"""
import math, random, threading, time

def _smooth(e0, e1, x):
    t = min(1.0, max(0.0, (x - e0) / (e1 - e0)))
    return t * t * (3 - 2 * t)

class Simulator:
    def __init__(self):
        self.lock = threading.Lock()
        self.reset()

    def reset(self):
        self.running = False; self.paused = False; self.phase = 'idle'  # idle | test | recovery | done
        self.samples = []; self.rows = []; self.seq = 0
        self.sim_t = 0.0; self.factor = 1.0; self.real_last = None
        self.protocol = None; self.manual_idx = 0; self.stop_t = None; self.recovery_sec = 150
        self.p = {}; self.vo2 = 4.0; self.hr = 70.0; self.peak_hr = 0
        self._acc = []; self.replay = None; self.replay_end = 0

    # ---------- control ----------
    def start(self, protocol, profile, factor=1.0):
        with self.lock:
            self.reset()
            self.protocol = protocol
            age = float(profile.get('age') or 35)
            self.p = {
                'vo2max': float(profile.get('vo2max') or 48),
                'hrrest': float(profile.get('hrrest') or 62),
                'hrmax': float(profile.get('hrmax') or round(208 - 0.7 * age)),
                'weight': float(profile.get('weightKg') or 80),
                'sex': profile.get('sex') or 'male',
            }
            self.hr = self.p['hrrest'] + 15; self.vo2 = 5.0
            self.factor = max(0.5, min(20.0, float(factor or 1)))
            self.running = True; self.phase = 'test'; self.real_last = time.time()
            threading.Thread(target=self._loop, daemon=True).start()
            return self.status()

    def start_rest(self, profile, factor=1.0):
        # Seated resting reading before the test (no protocol). HR settles toward resting, VO2 ~3.5-5.
        st = self.start({}, profile, factor)
        with self.lock:
            self.phase = 'rest'; self.hr = self.p['hrrest'] + 14; self.vo2 = 6.0
            return self.status()

    def start_rmr(self, profile, kind='calm', factor=1.0):
        """Pretend resting metabolic rate test, up to 20 minutes.
        kind: calm (steady by minute 5) | restless (settles around minute 11) | never (never steady) | leak (no nose clip)."""
        self.start({}, profile, factor)
        with self.lock:
            self.phase = 'rmr'; self.kind = kind; self._block = 1.0
            self.rest_vo2 = float(profile.get('restVo2') or 250.0)   # mL/min once settled
            return self.status()

    def _rmr_step(self):
        t = self.sim_t; settle = math.exp(-t / 80.0)
        wild = {'calm': 0.05, 'restless': 0.22 if t < 660 else 0.05, 'never': 0.22, 'leak': 0.30}[self.kind]
        if int(t) % 15 == 1:   # each 15 s row gets its own level, like a real resting trace
            self._block = max(0.3, 1 + max(-2, min(2, random.gauss(0, 1))) * wild)
        fidget = 0.12 if wild > 0.1 else 0.0
        vo2 = self.rest_vo2 * (1 + 0.35 * settle + fidget) * self._block * (0.7 if self.kind == 'leak' else 1)
        rer = 0.82 + 0.12 * settle + random.gauss(0, 0.006); vco2 = vo2 * rer
        ve = vco2 / 1000 * 30.0; rr = max(1.5, (3.0 if self.kind == 'leak' else 13.0) + random.gauss(0, 0.6)); kg = self.p['weight']
        hr = self.p['hrrest'] + 10 * settle + (6 * math.sin(t / 40.0) if wild > 0.1 else 0) + random.gauss(0, 0.6)
        cals = 1.44 * (3.941 * vo2 + 1.106 * vco2) / 24; fat = max(0.0, min(1.0, (1 - rer) / 0.3))
        if t >= 1200:
            self.phase = 'done'; self.running = False
        return {'t': round(t, 1), 'stage': 0, 'speed': 0, 'incline': 0, 'watts': 0, 'hr': round(hr), 'vo2': round(vo2), 'vco2': round(vco2), 'vo2kg': round(vo2 / kg, 2),
                'vco2kg': round(vco2 / kg, 2), 'rer': round(rer, 3), 've': round(ve, 2), 'rr': round(rr, 1), 'vt': round(ve / rr * 1000), 'veVo2': round(ve / vo2 * 1000, 2),
                'veVco2': round(ve / vco2 * 1000, 2), 'cals': round(cals), 'fat': round(cals * fat), 'cho': round(cals * (1 - fat)), 'fatPct': round(fat * 100), 'choPct': round(100 - fat * 100), 'phase': 'rmr'}

    def start_replay(self, rows, protocol, factor=10.0):
        """Play back a recorded test (KORR-style 15 s rows) as if it were happening now."""
        rows = sorted((r for r in rows if r.get('t') is not None), key=lambda r: r['t'])
        if len(rows) < 4:
            return self.status()
        st = self.start(protocol or {}, {}, factor)
        with self.lock:
            self.replay = rows; self.recovery_sec = 10 ** 9
            live = [r['t'] for r in rows if (r.get('vo2kg') or 0) > 0]
            pk = max(rows, key=lambda r: r.get('vo2kg') or 0)
            # exercise ends at the last row before VO2 falls well below peak (mask off / belt stopped)
            end = rows[-1]['t']
            for r in rows:
                if r['t'] > pk['t'] and (r.get('vo2kg') or 0) < 0.7 * (pk.get('vo2kg') or 1):
                    break
                end = r['t']
            self.replay_end = end
            return self.status()

    def pause(self, on):
        with self.lock:
            self._advance()
            self.paused = bool(on)
            return self.status()

    def stage(self, idx):
        with self.lock:
            self.manual_idx = max(0, int(idx))
            return self.status()

    def stop(self):
        with self.lock:
            self._advance()
            if self.phase == 'rmr':
                self.phase = 'done'; self.running = False
            if self.phase == 'test':
                self.phase = 'recovery'; self.stop_t = self.sim_t; self.peak_hr = self.hr
            return self.status()

    # ---------- model ----------
    def _stage_now(self):
        P = self.protocol or {}
        n = int(P.get('stageCount') or 10); sec = float(P.get('stageSec') or 120)
        i = self.manual_idx if P.get('manual') else int(self.sim_t // sec)
        i = max(i, 0)  # stages keep going past the planned count
        if P.get('mode') == 'bike':
            return {'n': i + 1, 'watts': float(P.get('startWatts', 75)) + i * float(P.get('wattStep', 25)), 'speed': 0, 'incline': 0}
        return {'n': i + 1, 'speed': round(float(P.get('startSpeed', 3.2)) + i * float(P.get('speedStep', 0.7)), 1),
                'incline': float(P.get('incline', 1)) + i * float(P.get('inclineStep', 0) or 0), 'watts': 0}

    def _demand(self, st):
        if self.phase != 'test':
            return 3.8 if self.phase == 'rest' else 4.5
        if st['watts']:
            return 7.0 + 10.8 * st['watts'] / self.p['weight']
        v = st['speed'] * 26.8224; g = st['incline'] / 100.0
        if st['speed'] < 3.7:
            return 3.5 + 0.1 * v + 1.8 * v * g
        return 3.5 + 0.2 * v + 0.9 * v * g

    def _replay_step(self):
        R, t = self.replay, self.sim_t
        j = next((i for i, r in enumerate(R) if r['t'] >= t), len(R) - 1)
        a, b = R[max(j - 1, 0)], R[j]
        f = 0.0 if b['t'] == a['t'] else min(1.0, max(0.0, (t - a['t']) / (b['t'] - a['t'])))
        def v(k):
            x, y = a.get(k), b.get(k)
            if x is None or y is None:
                return y if y is not None else x
            return x + (y - x) * f
        if self.phase == 'test' and t > self.replay_end:
            self.phase = 'recovery'; self.stop_t = t
        st = self._stage_now() if self.protocol else {'n': 1, 'speed': 0, 'incline': 0, 'watts': 0}
        spd = b.get('speed'); n = lambda k, d=0: (round(v(k), d) if v(k) is not None else None)
        s = {'t': round(t, 1), 'stage': st['n'], 'speed': spd if spd is not None else st['speed'], 'incline': b.get('incline') if b.get('incline') is not None else st['incline'],
             'watts': b.get('watts') or st.get('watts') or 0, 'phase': self.phase}
        for k, d in (('hr', 0), ('vo2kg', 2), ('vo2', 0), ('vco2', 0), ('vco2kg', 2), ('rer', 3), ('ve', 1), ('rr', 1), ('vt', 0), ('veVo2', 2), ('veVco2', 2), ('cals', 0), ('fat', 0), ('cho', 0), ('fatPct', 0), ('choPct', 0)):
            s[k] = n(k, d) if v(k) is not None else 0
        if self.phase != 'test':
            s['speed'] = 0
        if t >= R[-1]['t']:
            self.phase = 'done'; self.running = False
        return s

    def _step(self, dt):
        if self.replay:
            return self._replay_step()
        if self.phase == 'rmr':
            return self._rmr_step()
        st = self._stage_now()
        mx = self.p['vo2max']
        demand = self._demand(st)
        # soft cap near VO2 max (plateau)
        target = demand if demand < 0.9 * mx else 0.9 * mx + 0.1 * mx * (1 - math.exp(-(demand - 0.9 * mx) / (0.1 * mx)))
        tau = 30.0 if self.phase == 'test' else 45.0
        self.vo2 += (target - self.vo2) * min(1.0, dt / tau)
        frac = max(0.0, min(1.05, self.vo2 / mx))
        hrrest, hrmax = self.p['hrrest'], self.p['hrmax']
        if self.phase == 'test':
            hr_t = hrrest + (hrmax - hrrest) * (0.12 + 0.88 * frac ** 1.15)
            self.hr += (min(hr_t, hrmax) - self.hr) * min(1.0, dt / 20.0)
        elif self.phase == 'rest':
            self.hr += (self.p['hrrest'] - self.hr) * min(1.0, dt / 18.0)
        else:
            rt = self.sim_t - (self.stop_t or self.sim_t)
            self.hr = hrrest + 20 + (self.peak_hr - hrrest - 20) * math.exp(-rt / 85.0)
        rer = 0.79 + 0.33 * _smooth(0.42, 1.0, frac)
        if self.phase == 'recovery':  # CO2 washout keeps RER high early in recovery
            rer = max(rer, 1.15 - 0.002 * (self.sim_t - (self.stop_t or self.sim_t)))
        eq_co2 = 31.0 - 7.0 * min(frac, 0.84) + 90.0 * max(0.0, frac - 0.84) ** 1.5
        n = lambda s: 1 + random.gauss(0, s)
        vo2kg = max(2.0, self.vo2 * n(0.025))
        rer_s = rer * n(0.01)
        eq_co2_s = eq_co2 * n(0.02)
        vo2_l = vo2kg * self.p['weight'] / 1000.0
        vco2_l = vo2_l * rer_s
        ve = vco2_l * eq_co2_s
        rr = (14 + 34 * frac ** 2) * n(0.04)
        kcal_min = vo2_l * (3.815 + 1.232 * min(rer_s, 1.0))
        fat_pct = max(0.0, min(1.0, (1.0 - rer_s) / 0.3))
        cals = kcal_min * 60
        if self.phase != 'test':
            st = dict(st, speed=0, incline=0, watts=0)
        return {
            't': round(self.sim_t, 1), 'stage': st['n'], 'speed': st['speed'], 'incline': st['incline'], 'watts': st['watts'],
            'hr': round(self.hr * n(0.006)), 'vo2kg': round(vo2kg, 2), 'vo2': round(vo2_l * 1000), 'vco2': round(vco2_l * 1000),
            'vco2kg': round(vco2_l * 1000 / self.p['weight'], 2), 'rer': round(rer_s, 3), 've': round(ve, 1), 'rr': round(rr, 1),
            'vt': round(ve / rr * 1000), 'veVo2': round(ve / vo2_l, 2), 'veVco2': round(ve / vco2_l, 2),
            'cals': round(cals), 'fat': round(cals * fat_pct), 'cho': round(cals * (1 - fat_pct)),
            'fatPct': round(fat_pct * 100), 'choPct': round((1 - fat_pct) * 100), 'phase': self.phase,
        }

    def _row(self, acc, t_end):
        # KORR-style 15 s row (averages), same keys the app's CSV parser produces
        avg = lambda k: sum(a.get(k) or 0 for a in acc) / len(acc)
        r = {k: avg(k) for k in ('hr', 'vt', 'rr', 'incline', 'speed', 'watts', 'vo2', 'vo2kg', 've', 'vco2', 'vco2kg', 'rer', 'cals', 'cho', 'fat', 'fatPct', 'choPct')}
        r['t'] = int(round(t_end)); r['vo2ml'] = r['vo2'] / max(r['rr'], 1); r['vco2ml'] = r['vco2'] / max(r['rr'], 1)
        r['veVo2'] = r['ve'] / (r['vo2'] / 1000); r['veVco2'] = r['ve'] / (r['vco2'] / 1000)
        for k in r:
            if k != 't': r[k] = round(r[k], 2)
        r['hr'] = round(r['hr'])
        return r

    def _advance(self):
        if not self.running or self.real_last is None:
            return
        now = time.time()
        if self.paused:
            self.real_last = now; return
        steps = int((now - self.real_last) * self.factor)  # whole simulated seconds due
        self.real_last += steps / self.factor  # keep the leftover fraction for the next tick (at 1x a tick is only 0.2 s)
        target_t = self.sim_t + steps
        while self.sim_t + 1.0 <= target_t and self.running:
            self.sim_t += 1.0
            s = self._step(1.0)
            self.seq += 1; s['seq'] = self.seq
            self.samples.append(s); self.samples = self.samples[-1200:]
            self._acc.append(s)
            if len(self._acc) >= 15:
                self.rows.append(self._row(self._acc, self.sim_t)); self._acc = []
            if self.phase == 'rest' and self.sim_t >= 180:
                self.phase = 'done'; self.running = False
            if self.phase == 'recovery' and self.sim_t - self.stop_t >= self.recovery_sec:
                self.phase = 'done'; self.running = False
                if self._acc:
                    self.rows.append(self._row(self._acc, self.sim_t)); self._acc = []

    def _loop(self):
        while self.running:
            with self.lock:
                self._advance()
            time.sleep(0.2)

    # ---------- read ----------
    def status(self):
        st = self._stage_now() if self.protocol else None
        return {'source': 'replay' if self.replay else 'simulator', 'phase': self.phase, 'running': self.running, 'paused': self.paused,
                'simTime': round(self.sim_t, 1), 'factor': self.factor, 'stage': st, 'rows': len(self.rows),
                'latest': self.samples[-1] if self.samples else None}

    def since(self, seq):
        with self.lock:
            self._advance()
            new = [s for s in self.samples if s['seq'] > seq][-300:]
            out = self.status(); out['samples'] = new
            return out

    def korr_rows(self):
        with self.lock:
            return list(self.rows)
