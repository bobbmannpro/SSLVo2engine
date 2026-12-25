"""Run: python -m unittest discover tests     (starts the program on a spare port with an empty data folder)"""
import json, os, shutil, socket, subprocess, sys, tempfile, time, unittest, urllib.request, urllib.error
SRC = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'server')

class Program:
    def __init__(self, folder=None):
        self.dir = folder or tempfile.mkdtemp()
        for f in os.listdir(SRC):
            if f.endswith('.py') or f == 'index.html': shutil.copy2(os.path.join(SRC, f), self.dir)
        with socket.socket() as s: s.bind(('127.0.0.1', 0)); self.port = s.getsockname()[1]
        self.p = subprocess.Popen([sys.executable, os.path.join(self.dir, 'ssl_vo2_server.py'), '--port', str(self.port), '--no-browser', '--korr-dir', self.dir], stdout=subprocess.DEVNULL, stderr=None if os.environ.get("SHOW") else subprocess.DEVNULL)
        for _ in range(60):
            try: self.pin = self.call('/api/qrinfo')[1]['pin']; break
            except OSError: time.sleep(0.1)
    def call(self, path, body=None, pin=None, method=None, host='127.0.0.1'):
        h = {'Content-Type': 'application/json'}
        if pin is not None: h['X-PIN'] = pin
        r = urllib.request.Request(f'http://{host}:{self.port}{path}', data=None if body is None else json.dumps(body).encode(), headers=h, method=method)
        try:
            with urllib.request.urlopen(r, timeout=20) as x: return x.status, json.loads(x.read())
        except urllib.error.HTTPError as e: return e.code, json.loads(e.read())
    def stop(self): self.p.kill(); self.p.wait()

def lan():
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('10.255.255.255', 1)); return s.getsockname()[0]
    except OSError: return None

DATA = {'profiles': [{'id': 'p1', 'name': 'Sample Person', 'dob': '1990-06-15', 'sex': 'male', 'heightIn': 70, 'weightLb': 170}],
        'tests': [{'id': 't1', 'profileId': 'p1', 'date': '2026-01-02', 'protocol': {'mode': 'run', 'startSpeed': 3.2, 'speedStep': 0.7, 'incline': 1, 'stageSec': 120}, 'pre': {'restHr': 60}, 'log': {'1': {'hr1': 95, 'hr2': 101, 'rpe': 2, 'lactate': 1.2}, '2': {'hr1': 110, 'hr2': 118}},
                   'rows': [{'t': 15 * i, 'hr': 90 + i, 'vo2kg': 12 + i, 'vo2': 900, 'rer': 0.82, 'speed': 3.2} for i in range(1, 12)]}], 'settings': {'tech': 'Sample Tech'}}

class ServerTest(unittest.TestCase):
    def test_pairing_and_wrong_pins(self):
        s = Program()
        try:
            ip = lan()
            self.assertEqual(s.call('/api/state', pin=s.pin)[0], 200)
            if not ip or ip.startswith('127.'): self.skipTest('no Wi-Fi address here')
            self.assertEqual(s.call('/api/qrinfo', host=ip)[0], 403)                      # a phone can't read the PIN
            wrong = '0000' if s.pin != '0000' else '1111'
            codes = [s.call('/api/state', pin=wrong, host=ip)[0] for _ in range(9)]
            self.assertEqual(codes[0], 401); self.assertEqual(codes[-1], 429)
            self.assertEqual(s.call('/api/state', pin=s.pin, host=ip)[0], 429)             # even the right one waits a minute now
            self.assertEqual(s.call('/api/state', pin=s.pin)[0], 200)                      # the laptop itself is never locked out
        finally: s.stop()
    def test_damaged_client_file_opens_the_backup(self):
        s = Program(); self.assertEqual(s.call('/api/state', {'base': 0, 'data': DATA}, s.pin, 'PUT')[0], 200); s.stop()
        f = os.path.join(s.dir, 'data', 'ssl-vo2-data.json')
        with open(f, 'w') as x: x.write('{"version": 7, "data": {"profiles": [{"na')          # cut off half way
        s = Program(s.dir)
        try:
            self.assertEqual(s.call('/api/state', pin=s.pin)[1]['data']['profiles'][0]['name'], 'Sample Person')
            self.assertTrue([n for n in os.listdir(os.path.dirname(f)) if 'damaged' in n])
        finally: s.stop()
    def test_final_report_hands_over_the_right_files(self):
        s = Program(); t = os.path.join(s.dir, 'terminal'); os.makedirs(t)                    # stand-in for the VO2 Terminal
        with open(os.path.join(t, 'vo2_engine.py'), 'w') as f: f.write('class R: info={}\ndef analyze(c,p,i=None): return R()\n')
        with open(os.path.join(t, 'vo2_terminal.py'), 'w') as f: f.write('import os,shutil\ndef load_cfg(): return {}\ndef process_client(folder,cfg):\n    assert cfg["email"]["mode"]=="draft"\n    o=folder+" out"; shutil.copytree(folder,o,dirs_exist_ok=True); open(o+"/REVIEW.txt","w").write("All checks passed"); return o\n')
        s.stop(); c = os.path.join(s.dir, 'data', 'config.json'); cfg = json.load(open(c)); cfg['terminal_dir'] = t; json.dump(cfg, open(c, 'w')); s = Program(s.dir)
        try:
            s.call('/api/state', {'base': 0, 'data': DATA}, s.pin, 'PUT'); r = s.call('/api/final', {'testId': 't1'}, s.pin)[1]
            self.assertTrue(r['ok'], r); sheet = open(os.path.join(r['outDir'], 'test_sheet.csv')).read()
            self.assertIn('test_date,2026-01-02', sheet); self.assertIn('age,35', sheet); self.assertIn('2,3.2,1.0,95,2,101,1.2', sheet); self.assertIn('2,3.9,1.0,110,,118', sheet)
        finally: s.stop()
    def test_pretend_rmr(self):
        s = Program()
        try:
            self.assertEqual(s.call('/api/sim/rmr', {'factor': 20, 'kind': 'leak', 'profile': {'weightKg': 75}}, s.pin)[1]['phase'], 'rmr'); time.sleep(1.5)
            j = s.call('/api/live?since=0', pin=s.pin)[1]; self.assertGreater(len(j['samples']), 15); self.assertLess(j['latest']['rr'], 7); self.assertNotIn('rows15', j)
            r = s.call('/api/live?since=1000000000&rows=1', pin=s.pin)[1]; self.assertEqual(r['samples'], []); self.assertEqual(r['rows15'][0]['t'], 15)
            self.assertEqual(s.call('/api/sim/stop', {}, s.pin)[1]['phase'], 'done')
        finally: s.stop()

if __name__ == '__main__': unittest.main()
