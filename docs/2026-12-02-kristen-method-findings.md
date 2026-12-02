# What Kristen's workbooks show (found 2026-12-02)

Source: Kristen's finished workbook (.xlsx) and "cleaned" CSV for a run test, plus a second client's PDF. No client data is stored in this repo.

## Zones (6) come from RER, not fixed offsets
- The workbook's zone table is keyed on RER: warm-up ~0.80, endurance 0.85, tempo 1.00, VO2 max 1.10.
- Her "cleaned" CSV has a second table: HR and speed where RER reaches low, 0.85, 0.95, 1.00, 1.05, 1.10. Those are the zone start points:
  Z1 low, Z2 RER 0.85, Z3 RER 0.95, Z4 RER 1.00, Z5 RER 1.05, Z6 RER 1.10.
- Re-check (Opus, same day): the RER link is solid. Across 5 clients her aerobic threshold = Z2 start and anaerobic = Z4 start,
  and her cleaned CSV's RER table matches her zone starts. But no single fixed formula reproduces every client:
  a trendline fit matched client A exactly only with settings picked for that client, and averaging HR of rows with
  RER within +/-0.03 of each target (after dropping the first 8 rows) gets within ~0-4 bpm on complete tests.
  When a test never reaches RER 1.05-1.10 (2 of 5 clients), she sets the upper zones by judgment.
- So her "aerobic" and "anaerobic" thresholds are RER 0.85 and RER 1.00 HR. KORR's report uses ventilatory curves (VE/VO2, VE/VCO2), which is why the two differ.
- The warm-up trim changes the fit, so the "cleaning" step directly affects the zones.

## Fuel table
- Fat% / CHO% are NOT KORR's columns. They come from a lookup of RER -> carb%/fat% (Joe Friel table: RER 0.70 = 100% fat, 1.00 = 100% carb) in the workbook.
- Fat cals = (cals/hr x 0.95) x fat%; CHO cals = (cals/hr x 0.95) x CHO%. Also 30% and 10% of total cals/hr.
- Rows: HR 100..180 step 10, each with speed, cals/hr and RER averaged near that HR.

## Other
- Max HR in zone sheet is entered manually; some zone text is hand-typed.
- Her HR-band averaging did not match a simple window on the raw file (could not reproduce exactly).

## To do in the app (not yet changed, waiting for go-ahead)
- Add RER-based thresholds/zones with a trim control for the fit; keep KORR-style thresholds as a second option.
- Use the Friel RER lookup for fat/CHO and the 0.95 factor.
