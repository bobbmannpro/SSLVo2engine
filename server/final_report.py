"""Build the final SSL report with Bobby's VO2 Terminal (its own cleaning + report code, unchanged).

Run as its own process by ssl_vo2_server.py:
    python final_report.py <VO2 Terminal folder> <client folder> <open 0|1>
The client folder already holds test_sheet.csv + the KORR CSV (+ KORR PDF if there is one).
Prints one JSON line at the end: {"ok":true,"outDir":...,"review":...,"files":[...]} or {"ok":false,"error":...}.

Nothing in the VO2 Terminal folder is changed. Emails are never sent from here: the Terminal's own
"send" / Gmail-draft modes are switched to plain draft files for this run.
"""
import json, os, sys, io, contextlib, traceback

def _fill_missing_info(T):
    """When there is no KORR PDF, the Terminal leaves date, height and weight blank on the report.
    Fill them from the test sheet instead (only where the KORR files gave nothing). The Terminal's files are not changed."""
    import vo2_engine as E, datetime, re
    orig = E.analyze
    def analyze(csv_path, pdf_path, intake=None, *a, **k):
        R = orig(csv_path, pdf_path, intake, *a, **k)
        it = intake or {}
        info = R.info
        d = (it.get('test_date') or '').strip()
        if d and not info.get('date'):
            try: info['date'] = datetime.date.fromisoformat(d).strftime('%m/%d/%Y')
            except ValueError: info['date'] = d
        w = re.findall(r'[\d.]+', str(it.get('weight') or ''))
        if w and not info.get('weight_lbs'):
            v = float(w[0]); info['weight_lbs'] = f'{v:g}'
        h = re.findall(r'[\d.]+', str(it.get('height') or ''))
        if h and not info.get('height'):
            inch = float(h[0]); info['height'] = f"{int(inch // 12)}' {inch % 12:g}\""
        return R
    E.analyze = analyze
    if hasattr(T, 'analyze'): T.analyze = analyze

def main():
    term, folder, open_after = sys.argv[1], sys.argv[2], sys.argv[3] == '1'
    if not os.path.isfile(os.path.join(term, 'vo2_terminal.py')):
        return {'ok': False, 'error': f'VO2 Terminal not found in: {term}'}
    sys.path.insert(0, term)
    sys.dont_write_bytecode = True          # no __pycache__ written into the Terminal folder
    buf = io.StringIO()
    try:
        with contextlib.redirect_stdout(buf):
            import vo2_terminal as T
            cfg = T.load_cfg()
            _fill_missing_info(T)
            cfg['open_email_when_done'] = bool(open_after)
            cfg['email'] = dict(cfg.get('email', {}), mode='draft')
            for c in (cfg.get('coaches') or {}).values():
                if isinstance(c, dict): c['gmail_draft_app_password'] = ''
            out = T.process_client(folder, cfg)
    except ModuleNotFoundError as e:
        return {'ok': False, 'error': f'Python on this computer is missing "{e.name}". Install it with:  py -m pip install {e.name}', 'log': buf.getvalue()[-2000:]}
    except Exception:
        return {'ok': False, 'error': traceback.format_exc()[-1500:], 'log': buf.getvalue()[-2000:]}
    if not out:
        return {'ok': False, 'error': 'The VO2 Terminal found no raw KORR export in the folder.', 'log': buf.getvalue()[-2000:]}
    review = ''
    rp = os.path.join(out, 'REVIEW.txt')
    if os.path.exists(rp):
        review = open(rp, encoding='utf-8', errors='replace').read()
    files = sorted(f for f in os.listdir(out) if os.path.isfile(os.path.join(out, f)))
    return {'ok': True, 'outDir': out, 'review': review, 'files': files, 'log': buf.getvalue()[-3000:]}

if __name__ == '__main__':
    try:
        res = main()
    except Exception:
        res = {'ok': False, 'error': traceback.format_exc()[-1500:]}
    sys.stdout.write('\n' + json.dumps(res) + '\n')
