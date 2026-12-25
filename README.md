# SSL VO2 Lab

Phone-friendly app for VO2 max / lactate tests with the KORR CardioCoach Pro. Single file: `index.html`.

Stage 1: client profiles, pre-test checks, protocol clock, KORR CSV import + clean-up, Kristen-style report, Excel/CSV export.
Rebuild: `python3 build.py` (run `npm install` first to refresh the libraries). Tests: `node --test tests/*.test.js` and `python -m unittest discover tests`. No client data is stored in this repo (data lives in the phone's browser or the computer program's data folder; use Backup).
Draft items to confirm with Kristen: zone rule, fitness standards beyond male 30-39, threshold method.
