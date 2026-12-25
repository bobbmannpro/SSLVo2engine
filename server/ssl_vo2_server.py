#!/usr/bin/env python3
"""SSL VO2 Lab - computer program.

Run:  python ssl_vo2_server.py            (or double-click start.bat on Windows)
Then open the address it prints on this computer, or on a phone on the same Wi-Fi.

What it does
- Serves the SSL VO2 Lab app and keeps all clients/tests in one file (data/ssl-vo2-data.json),
  with a dated backup copy each day (data/backups/YYYY-MM-DD.json).
- Lists KORR CSV exports from a folder on this computer so the app can import them directly.
- Read-only recorder for the CardioCoach USB serial port (needs: pip install pyserial).
  It only listens and saves raw bytes to data/captures/; it never sends anything to the device.
- Access needs a PIN (shown in this window) so others on the Wi-Fi can't open client data.
"""
import hmac, json, os, sys, socket, secrets, threading, time, datetime, argparse, mimetypes, glob, re, io, csv, shutil, subprocess
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from cc_sim import Simulator
SIM = Simulator()
STRAP = {'hr': None, 't': 0.0, 'name': ''}  # latest heart rate pushed by a browser connected to a Bluetooth strap

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, 'data')
CFG_PATH = os.path.join(DATA, 'config.json')
STATE_PATH = os.path.join(DATA, 'ssl-vo2-data.json')
lock = threading.Lock()

def now_str():
    return datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')

def log(msg):
    print(f'[{now_str()}] {msg}', flush=True)

def load_json(path, default):
    try:
        with open(path, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return default

def save_json(path, obj):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8') as f:
        json.dump(obj, f); f.flush(); os.fsync(f.fileno())   # really on the disk before it replaces the old file
    os.replace(tmp, path)

def default_korr_dir():
    home = os.path.expanduser('~')
    for c in [os.path.join(home, 'Desktop', 'Cardio Coach Tests'), os.path.join(home, 'OneDrive', 'Desktop', 'Cardio Coach Tests'),
              os.path.join(home, 'Documents'), os.path.join(home, 'Desktop')]:
        if os.path.isdir(c):
            return c
    return home

# ---------------- state ----------------
CFG = {}
STATE = {'version': 0, 'data': None}
PORT, HOST = 8765, '0.0.0.0'

def load_all(args):
    global CFG, STATE
    os.makedirs(DATA, exist_ok=True)
    CFG = load_json(CFG_PATH, {})
    if not CFG.get('pin'):
        CFG['pin'] = f'{secrets.randbelow(10000):04d}'
    if args.korr_dir:
        CFG['korr_dir'] = args.korr_dir
    CFG.setdefault('korr_dir', default_korr_dir())
    save_json(CFG_PATH, CFG)
    STATE = load_state()

def load_state():
    """Read the client file. If it is damaged, keep it aside and open the newest good daily backup instead of starting empty."""
    blank = {'version': 0, 'data': None}
    def good(path):
        s = load_json(path, None)
        return s if isinstance(s, dict) and 'version' in s and 'data' in s else None
    if not os.path.exists(STATE_PATH):
        return blank
    s = good(STATE_PATH)
    if s:
        return s
    aside = STATE_PATH + '.damaged-' + datetime.datetime.now().strftime('%Y-%m-%d_%H%M%S')
    shutil.copy2(STATE_PATH, aside)
    log(f'The client file could not be read. Kept a copy at {aside}')
    for b in sorted(glob.glob(os.path.join(DATA, 'backups', '*.json')), reverse=True):
        s = good(b)
        if s:
            log(f'Opened the backup from {os.path.basename(b)[:-5]} instead.')
            return s
    log('No good backup was found, so the list starts empty. The damaged copy is still there.')
    return blank

# Wrong-PIN limit: a 4-digit PIN could be guessed in minutes by a program on the same Wi-Fi without this.
BAD_PIN = {}   # address -> (wrong tries, time of the last one)
MAX_BAD, BAD_WAIT = 8, 60

def write_state(data):
    STATE['version'] += 1
    STATE['data'] = data
    STATE['saved'] = now_str()
    save_json(STATE_PATH, STATE)
    day = datetime.date.today().isoformat()
    save_json(os.path.join(DATA, 'backups', f'{day}.json'), STATE)  # one dated copy per day (latest of that day)

# ---------------- serial recorder (read-only) ----------------
class Recorder:
    def __init__(self):
        self.thread = None; self.stop_flag = False; self.port = None; self.baud = None
        self.bytes = 0; self.file = None; self.path = None; self.error = None; self.last = b''; self.started = None

    def ports(self):
        try:
            from serial.tools import list_ports
        except Exception:
            return {'available': False, 'ports': [], 'note': 'pyserial not installed (run: pip install pyserial)'}
        out = []
        for p in list_ports.comports():
            out.append({'device': p.device, 'description': p.description, 'hwid': p.hwid})
        return {'available': True, 'ports': out}

    def start(self, port, baud):
        if self.thread and self.thread.is_alive():
            return {'ok': False, 'error': 'Already recording'}
        try:
            import serial
        except Exception:
            return {'ok': False, 'error': 'pyserial not installed (run: pip install pyserial)'}
        try:
            ser = serial.serial_for_url(port, baudrate=int(baud), timeout=0.2)  # opening does not send data
        except Exception as e:
            return {'ok': False, 'error': f'Could not open {port}: {e}. Close the KORR program first if it is open.'}
        os.makedirs(os.path.join(DATA, 'captures'), exist_ok=True)
        stamp = datetime.datetime.now().strftime('%Y-%m-%d_%H%M%S')
        self.path = os.path.join(DATA, 'captures', f'{stamp}_{os.path.basename(port)}_{baud}.log')
        self.file = open(self.path, 'w', encoding='utf-8')
        self.file.write(f'# CardioCoach port capture {now_str()} port={port} baud={baud}\n# columns: iso_time<TAB>hex bytes\n')
        self.port, self.baud, self.bytes, self.error, self.last, self.started = port, int(baud), 0, None, b'', time.time()
        self.stop_flag = False
        def run():
            try:
                while not self.stop_flag:
                    chunk = ser.read(4096)
                    if chunk:
                        self.bytes += len(chunk); self.last = (self.last + chunk)[-64:]
                        self.file.write(datetime.datetime.now().isoformat(timespec='milliseconds') + '\t' + chunk.hex(' ') + '\n'); self.file.flush()
            except Exception as e:
                self.error = str(e)
            finally:
                try: ser.close()
                except Exception: pass
                try: self.file.close()
                except Exception: pass
        self.thread = threading.Thread(target=run, daemon=True); self.thread.start()
        log(f'Recording {port} at {baud} -> {self.path}')
        return {'ok': True, 'path': self.path}

    def stop(self):
        self.stop_flag = True
        if self.thread: self.thread.join(timeout=2)
        log(f'Recording stopped. {self.bytes} bytes saved.')
        return {'ok': True, 'bytes': self.bytes, 'path': self.path}

    def status(self):
        rec = bool(self.thread and self.thread.is_alive())
        return {'recording': rec, 'port': self.port, 'baud': self.baud, 'bytes': self.bytes, 'path': self.path,
                'error': self.error, 'seconds': round(time.time() - self.started) if rec and self.started else 0,
                'lastHex': self.last.hex(' '), 'lastText': ''.join(chr(b) if 32 <= b < 127 else '.' for b in self.last)}

REC = Recorder()

# ---------------- HTTP ----------------
APP_FILE = os.path.join(HERE, 'index.html')


# ---------- final report through the VO2 Terminal ----------
KORR_HEAD = ['Time','HR','Tidal Volume','Respiratory Rate','Incline','Speed','VO2','VO2','VO2','VE/VO2','VE','VCO2','VCO2','VCO2','VE/VCO2','RER','Calories','CHO','Fat','Fat','CHO']
KORR_UNITS = ['min:sec','BPM','mL','breaths / min','Percent','MPH','mL','mL/min','mL/kg/min','','L/min','mL','mL/min','mL/kg/min','','','Cals/hr','Cals/hr','Cals/hr','%','%']
KORR_KEYS = ['t','hr','vt','rr','incline','speed','vo2ml','vo2','vo2kg','veVo2','ve','vco2ml','vco2','vco2kg','veVco2','rer','cals','cho','fat','fatPct','choPct']

def default_terminal_dir():
    for d in (os.path.join(os.path.expanduser('~'), 'Desktop', 'Sport Speed Lab', 'VO2 Terminal'),
              os.path.join(os.path.expanduser('~'), 'OneDrive', 'Desktop', 'Sport Speed Lab', 'VO2 Terminal')):
        if os.path.isdir(d):
            return d
    return os.path.join(os.path.expanduser('~'), 'Desktop', 'Sport Speed Lab', 'VO2 Terminal')

def safe_name(s):
    return re.sub(r'[^A-Za-z0-9 ._-]', '', str(s or '')).strip() or 'Client'

def rows_to_korr_csv(rows, bike=False):
    """Write app rows back out in KORR's 21-column export layout (used when the original file is not on this computer)."""
    out = io.StringIO(); w = csv.writer(out, quoting=csv.QUOTE_ALL, lineterminator='\r\n')
    head, units = list(KORR_HEAD), list(KORR_UNITS)
    if bike:
        head[5], units[5] = 'Resistance', 'Watts'
    w.writerow(head); w.writerow(units)
    for r in rows:
        line = []
        for k in KORR_KEYS:
            v = r.get('watts' if (bike and k == 'speed') else k)
            if k == 't':
                v = int(v or 0); line.append(f'{v // 60}:{v % 60:02d}')
            else:
                line.append('-' if v is None else (f'{v:.3f}'.rstrip('0').rstrip('.') if isinstance(v, float) else str(v)))
        w.writerow(line)
    return out.getvalue()

def test_sheet_csv(t, p, settings):
    """The SSL test sheet the VO2 Terminal reads: intake lines, then one row per stage."""
    pre, P = t.get('pre') or {}, t.get('protocol') or {}
    age = ''
    try:
        b = datetime.date.fromisoformat(p.get('dob') or ''); d = datetime.date.fromisoformat(t.get('date') or '')
        age = d.year - b.year - ((d.month, d.day) < (b.month, b.day))
    except Exception:
        pass
    h, wgt = pre.get('heightIn') or p.get('heightIn') or '', pre.get('weightLb') or p.get('weightLb') or ''
    def yn(k, detail):
        return ' '.join(str(x) for x in (pre.get(k) or '', pre.get(detail) or '') if x).strip()
    intake = [('name', p.get('name', '')), ('test_date', t.get('date', '')), ('coach', settings.get('tech', '')), ('client_email', p.get('email', '')), ('phone', p.get('phone', '')),
              ('birthdate', p.get('dob', '')), ('age', age), ('height', f'{h} in' if h else ''), ('weight', f'{wgt} lb' if wgt else ''),
              ('gender', p.get('sex', '')), ('hydration', pre.get('hydration', '')), ('exercise_24h', yn('exercise', 'exerciseDetail')),
              ('food_12h', yn('fasting', 'fastingHrs')), ('caffeine_12h', yn('caffeine', 'caffeineAmt')),
              ('resting_hr', pre.get('restHr', '')), ('resting_vo2', pre.get('restVo2', '')), ('resting_lactate', pre.get('restLactate', '')),
              ('pre_test_bp', pre.get('bp', ''))]
    out = io.StringIO(); w = csv.writer(out, lineterminator='\n')
    out.write('# Written by the SSL VO2 Lab app from the stage log\n')
    for k, v in intake:
        w.writerow([k, '' if v is None else v])
    w.writerow(['interval', 'mph_watts', 'incline', 'hr1', 'rpe', 'hr2', 'lactate', 'notes'])
    log = t.get('log') or {}
    bike = P.get('mode') == 'bike'; sec = float(P.get('stageSec') or 120)
    ns = sorted(int(k) for k, v in log.items() if str(k).isdigit() and isinstance(v, dict) and any(x not in ('', None) for x in v.values()))
    for n in range(1, (max(ns) if ns else 0) + 1):
        L = log.get(str(n)) or log.get(n) or {}
        work = (float(P.get('startWatts', 75)) + (n - 1) * float(P.get('wattStep', 25))) if bike else round(float(P.get('startSpeed', 3.2)) + (n - 1) * float(P.get('speedStep', 0.7)), 1)
        inc = '' if bike else float(P.get('incline', 1)) + (n - 1) * float(P.get('inclineStep', 0) or 0)
        g = lambda k: '' if L.get(k) in ('', None) else L.get(k)
        w.writerow([f'{sec / 60:g}', f'{work:g}', inc, g('hr1'), g('rpe'), g('hr2') if g('hr2') != '' else g('hr'), g('lactate'), ''])
    return out.getvalue()

def build_final_report(test_id, open_after):
    with lock:
        data = json.loads(json.dumps(STATE['data'] or {}))
    t = next((x for x in data.get('tests', []) if x.get('id') == test_id), None)
    if not t:
        return {'ok': False, 'error': 'Test not found on the computer yet - wait for the sync and try again.'}
    p = next((x for x in data.get('profiles', []) if x.get('id') == t.get('profileId')), None) or {}
    if not t.get('rows'):
        return {'ok': False, 'error': 'Add the KORR data to this test first.'}
    term = CFG.get('terminal_dir') or default_terminal_dir()
    client = safe_name(p.get('name'))
    folder = os.path.join(DATA, 'final', safe_name(t.get('date') or 'undated'), client)   # the Terminal uses the folder name as the client name
    if os.path.isdir(folder):
        shutil.rmtree(folder, ignore_errors=True)
    os.makedirs(folder, exist_ok=True)
    # the original KORR files when they are on this computer, otherwise the rows the app holds
    used = 'app data'
    kd = os.path.realpath(CFG.get('korr_dir', '')); src = os.path.realpath(os.path.join(kd, t.get('source') or 'none'))
    if (t.get('source') or '').lower().endswith('.csv') and src.startswith(kd + os.sep) and os.path.isfile(src):
        stem = os.path.splitext(os.path.basename(src))[0].lower(); num = re.search(r'\d{6}', stem)
        try:
            with open(src, 'r', encoding='utf-8-sig', errors='replace') as f:
                head = [h.strip().lower() for h in next(csv.reader(f))]
        except Exception:
            head = []
        if any(h in head for h in ('speed', 'resistance', 'power', 'watts', 'workload')):
            shutil.copy2(src, folder); used = os.path.basename(src)
        else:   # KORR's short export has no speed column: use the app's rows (speed filled in from the protocol)
            with open(os.path.join(folder, os.path.splitext(os.path.basename(src))[0] + ' with speed.csv'), 'w', encoding='utf-8', newline='') as f:
                f.write(rows_to_korr_csv(t['rows'], (t.get('protocol') or {}).get('mode') == 'bike'))
            used = os.path.basename(src) + ' (speed added from the protocol)'
        for f in sorted(os.listdir(os.path.dirname(src))):
            if f.lower().endswith('.pdf') and (os.path.splitext(f)[0].lower() == stem or (num and num.group(0) in f)):
                shutil.copy2(os.path.join(os.path.dirname(src), f), folder); used += ' + ' + f; break
    else:
        with open(os.path.join(folder, f'VO2 app data {client}.csv'), 'w', encoding='utf-8', newline='') as f:
            f.write(rows_to_korr_csv(t['rows'], (t.get('protocol') or {}).get('mode') == 'bike'))
    with open(os.path.join(folder, 'test_sheet.csv'), 'w', encoding='utf-8', newline='') as f:
        f.write(test_sheet_csv(t, p, data.get('settings') or {}))
    try:
        r = subprocess.run([sys.executable, os.path.join(HERE, 'final_report.py'), term, folder, '1' if open_after else '0'],
                           capture_output=True, text=True, timeout=240, encoding='utf-8', errors='replace')
        res = json.loads(r.stdout.strip().splitlines()[-1])
    except subprocess.TimeoutExpired:
        return {'ok': False, 'error': 'The VO2 Terminal took longer than 4 minutes.'}
    except Exception as e:
        return {'ok': False, 'error': f'Could not run the VO2 Terminal: {e}'}
    res['used'] = used; res['terminal'] = term
    if res.get('ok'):
        FINAL[test_id] = res['outDir']
        log(f"Final report built for {client}: {res['outDir']}")
    return res

FINAL = {}   # test id -> output folder of the last final report (for serving the PDF back to the browser)

class H(BaseHTTPRequestHandler):
    server_version = 'SSLVO2/1'

    def log_message(self, fmt, *a):
        pass  # keep the terminal quiet; important events are logged explicitly

    def send(self, code, body, ctype='application/json'):
        if isinstance(body, (dict, list)):
            body = json.dumps(body).encode()
        elif isinstance(body, str):
            body = body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Now', str(int(time.time() * 1000)))   # lets phones run the test clock on this computer's time
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def authed(self):
        ip = self.client_address[0]; tries, last = BAD_PIN.get(ip, (0, 0))
        if tries >= MAX_BAD and time.time() - last < BAD_WAIT:
            return False
        pin = self.headers.get('X-PIN', '')
        if hmac.compare_digest(pin.encode('utf-8', 'replace'), CFG['pin'].encode()):
            BAD_PIN.pop(ip, None); return True
        if pin and ip not in ('127.0.0.1', '::1'):
            BAD_PIN[ip] = ((tries if time.time() - last < BAD_WAIT * 5 else 0) + 1, time.time())
        return False

    def refuse(self):
        locked = BAD_PIN.get(self.client_address[0], (0, 0))[0] >= MAX_BAD
        return self.send(429 if locked else 401, {'error': 'Too many wrong PINs. Wait a minute.' if locked else 'PIN required'})

    def body(self):
        n = int(self.headers.get('Content-Length', '0') or 0)
        if n > 50 * 1024 * 1024:
            raise ValueError('too large')
        return json.loads(self.rfile.read(n) or b'{}')

    def do_GET(self):
        u = urlparse(self.path); q = parse_qs(u.query)
        if u.path in ('/', '/index.html'):
            try:
                with open(APP_FILE, 'rb') as f:
                    return self.send(200, f.read(), 'text/html; charset=utf-8')
            except FileNotFoundError:
                return self.send(500, 'index.html missing next to ssl_vo2_server.py', 'text/plain')
        if u.path == '/api/ping':
            return self.send(200, {'ok': True, 'app': 'ssl-vo2', 'authed': self.authed()})
        if u.path == '/manifest.json':
            return self.send(200, {'name': 'SSL VO2 Lab', 'short_name': 'SSL VO2', 'start_url': '/', 'display': 'standalone', 'background_color': '#0f1720', 'theme_color': '#0f1720'})
        if u.path == '/api/qrinfo':  # phone pairing QR: only shown on the laptop itself, since it carries the PIN
            if self.client_address[0] not in ('127.0.0.1', '::1'):
                return self.send(403, {'error': 'Open this on the laptop'})
            return self.send(200, {'pin': CFG['pin'], 'urls': [f'http://{ip}:{PORT}/#pin={CFG["pin"]}' for ip in lan_ips()] if HOST != '127.0.0.1' else []})
        if not self.authed():
            return self.refuse()
        if u.path == '/api/state':
            with lock:
                since = int(q.get('since', ['-1'])[0])
                if since == STATE['version']:
                    return self.send(200, {'version': STATE['version'], 'unchanged': True})
                return self.send(200, {'version': STATE['version'], 'data': STATE['data']})
        if u.path == '/api/korr/files':
            d = CFG.get('korr_dir', '')
            files = []
            if os.path.isdir(d):
                for p in glob.glob(os.path.join(d, '**', '*.csv'), recursive=True)[:2000]:
                    try:
                        st = os.stat(p)
                        files.append({'name': os.path.relpath(p, d), 'size': st.st_size, 'mtime': st.st_mtime})
                    except OSError:
                        pass
            files.sort(key=lambda x: -x['mtime'])
            return self.send(200, {'dir': d, 'exists': os.path.isdir(d), 'files': files[:60]})
        if u.path == '/api/korr/file':
            d = os.path.realpath(CFG.get('korr_dir', ''))
            p = os.path.realpath(os.path.join(d, q.get('name', [''])[0]))
            if not p.startswith(d + os.sep) or not p.lower().endswith('.csv') or not os.path.isfile(p):
                return self.send(404, {'error': 'not found'})
            with open(p, 'r', encoding='utf-8-sig', errors='replace') as f:
                return self.send(200, f.read(), 'text/csv; charset=utf-8')
        if u.path == '/api/serial/ports':
            return self.send(200, REC.ports())
        if u.path == '/api/serial/status':
            return self.send(200, REC.status())
        if u.path == '/api/live':
            out = SIM.since(int(q.get('since', ['0'])[0] or 0))
            if q.get('rows'):
                out['rows15'] = SIM.korr_rows()   # the whole test so far, so a phone opened late sees all of it
            out['strap'] = {'hr': STRAP['hr'], 'age': round(time.time() - STRAP['t'], 1) if STRAP['t'] else None, 'name': STRAP['name']}
            return self.send(200, out)
        if u.path == '/api/final/file':
            d = FINAL.get(q.get('test', [''])[0]); name = os.path.basename(q.get('name', [''])[0])
            p = os.path.join(d, name) if d else ''
            if not d or not os.path.isfile(p):
                return self.send(404, {'error': 'not found'})
            ctype = 'application/pdf' if name.lower().endswith('.pdf') else 'text/plain; charset=utf-8'
            with open(p, 'rb') as f:
                return self.send(200, f.read(), ctype)
        if u.path == '/api/sim/rows':
            return self.send(200, {'rows': SIM.korr_rows()})
        return self.send(404, {'error': 'not found'})

    def do_PUT(self):
        u = urlparse(self.path)
        if not self.authed():
            return self.refuse()
        if u.path == '/api/state':
            try:
                b = self.body()
            except Exception:
                return self.send(400, {'error': 'bad body'})
            with lock:
                if b.get('base') != STATE['version']:
                    return self.send(409, {'version': STATE['version'], 'data': STATE['data']})
                write_state(b.get('data'))
                return self.send(200, {'version': STATE['version']})
        return self.send(404, {'error': 'not found'})

    def do_POST(self):
        u = urlparse(self.path)
        if not self.authed():
            return self.refuse()
        try:
            b = self.body()
        except Exception:
            return self.send(400, {'error': 'bad body'})
        if u.path == '/api/serial/start':
            return self.send(200, REC.start(b.get('port', ''), b.get('baud', 115200)))
        if u.path == '/api/serial/stop':
            return self.send(200, REC.stop())
        if u.path == '/api/admin/quit':
            log('Closing so a newer copy can start.')
            self.send(200, {'ok': True})
            threading.Thread(target=lambda: (time.sleep(0.3), os._exit(0)), daemon=True).start()
            return
        if u.path == '/api/hr':
            try:
                STRAP['hr'] = int(b.get('hr')); STRAP['t'] = time.time(); STRAP['name'] = str(b.get('name', ''))[:40]
            except Exception:
                return self.send(400, {'error': 'bad hr'})
            return self.send(200, {'ok': True})
        if u.path == '/api/sim/start':
            log(f"Simulator started at {b.get('factor', 1)}x")
            return self.send(200, SIM.start(b.get('protocol') or {}, b.get('profile') or {}, b.get('factor', 1)))
        if u.path == '/api/sim/replay':
            log(f"Replay of a recorded test at {b.get('factor', 10)}x")
            return self.send(200, SIM.start_replay(b.get('rows') or [], b.get('protocol') or {}, b.get('factor', 10)))
        if u.path == '/api/sim/rest':
            log('Simulator: resting reading')
            return self.send(200, SIM.start_rest(b.get('profile') or {}, b.get('factor', 1)))
        if u.path == '/api/sim/rmr':
            kind = b.get('kind') if b.get('kind') in ('calm', 'restless', 'never', 'leak') else 'calm'
            log(f"Simulator: pretend RMR test ({kind}) at {b.get('factor', 1)}x")
            return self.send(200, SIM.start_rmr(b.get('profile') or {}, kind, b.get('factor', 1)))
        if u.path == '/api/sim/pause':
            return self.send(200, SIM.pause(b.get('on', True)))
        if u.path == '/api/sim/stage':
            return self.send(200, SIM.stage(b.get('index', 0)))
        if u.path == '/api/sim/stop':
            log('Simulator: test stopped, recording recovery')
            return self.send(200, SIM.stop())
        if u.path == '/api/sim/reset':
            SIM.reset(); return self.send(200, SIM.status())
        if u.path == '/api/final':
            return self.send(200, build_final_report(b.get('testId', ''), bool(b.get('open'))))
        if u.path == '/api/korr/dir':
            d = b.get('dir', '')
            if not os.path.isdir(d):
                return self.send(400, {'error': 'Folder not found on this computer'})
            CFG['korr_dir'] = d; save_json(CFG_PATH, CFG); log(f'KORR export folder set to {d}')
            return self.send(200, {'ok': True, 'dir': d})
        return self.send(404, {'error': 'not found'})

def lan_ips():
    ips = set()
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); s.connect(('10.255.255.255', 1)); ips.add(s.getsockname()[0]); s.close()
    except Exception:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if not ip.startswith('127.'): ips.add(ip)
    except Exception:
        pass
    return sorted(ips)

def main():
    ap = argparse.ArgumentParser(description='SSL VO2 Lab computer program')
    ap.add_argument('--port', type=int, default=8765)
    ap.add_argument('--korr-dir', help='Folder where the KORR software saves CSV exports')
    ap.add_argument('--host', default='0.0.0.0', help='0.0.0.0 = allow phones on the same Wi-Fi; 127.0.0.1 = this computer only')
    ap.add_argument('--no-browser', action='store_true', help='Do not open the phone QR page on start')
    args = ap.parse_args()
    global PORT, HOST
    PORT, HOST = args.port, args.host
    load_all(args)
    try:  # ask an already-running copy (same PIN) to close, so updates never leave two copies running
        import urllib.request
        req = urllib.request.Request(f'http://127.0.0.1:{args.port}/api/admin/quit', data=b'{}', method='POST', headers={'X-PIN': CFG['pin'], 'Content-Type': 'application/json'})
        urllib.request.urlopen(req, timeout=1.5); time.sleep(1.0); log('Closed the older copy that was running.')
    except Exception:
        pass
    ThreadingHTTPServer.allow_reuse_address = False  # Windows would otherwise let two copies share the port
    try:
        srv = ThreadingHTTPServer((args.host, args.port), H)
    except OSError:
        print(f'Port {args.port} is already in use by another program. Close other SSL VO2 Lab windows (or end Python in Task Manager) and run start.bat again.')
        input('Press Enter to close.'); return
    line = '=' * 60
    print(line)
    print('  SSL VO2 Lab is running')
    print(f'  On this computer:  http://localhost:{args.port}')
    if args.host != '127.0.0.1':
        for ip in lan_ips():
            print(f'  On your phone:     http://{ip}:{args.port}   (same Wi-Fi)')
    print(f'  PIN:               {CFG["pin"]}')
    print(f'  KORR export folder: {CFG["korr_dir"]}')
    print(f'  Data saved in:     {DATA}')
    print('  Keep this window open during testing. Close it (or press Ctrl+C) to stop.')
    print(line, flush=True)
    if not args.no_browser:
        try:
            import webbrowser; webbrowser.open(f'http://localhost:{args.port}/#qr')  # laptop shows the QR; phones scan it
        except Exception:
            pass
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if REC.thread and REC.thread.is_alive():
            REC.stop()
        log('Stopped.')

if __name__ == '__main__':
    main()
