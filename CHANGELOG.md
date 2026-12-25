# Changelog

## 2026-12-24 (test branch, not on main yet)
Fixed
- A heart rate typed on the phone or laptop is no longer replaced by the automatic one when the stage ends.
- Half-typed numbers stay put when the stage changes.
- Tests started after 6 pm Dallas time are saved with today's date (it was tomorrow's).
- Phone and laptop share one test clock, so a phone whose own clock is off shows the right time and stage.
- Bike reports keep every stage. Steps bigger than 25% (like 75 to 100 W) used to cut the test after stage 1.
- Bike reports show power in watts, and simulator bike recordings include watts.
- Old reports keep the client's age on the test day.
- A damaged client file opens the newest good daily backup, and the damaged copy is kept.
- Eight wrong PINs from one device means a one-minute wait.
- The Final report button works on a test that has no source file name.
- Client name and results taken out of code comments. The outdated 2026-12-02 zip is gone.
Added
- RMR measuring rules with tests (`src/rmr.js`, `docs/2026-12-24-rmr-rules.md`) and a pretend RMR test in the simulator.
- RMR test mode (New RMR test on a client): Quick or Full 20, tap checklist, the Ring screen on laptop and phone, result page with print and CSV, and loading KORR's RMR file. Simulator results are marked as practice.
- Tests: `node --test tests/*.test.js` and `python -m unittest discover tests`.
- `build.py` works without `npm install` and keeps all three `index.html` copies the same.
