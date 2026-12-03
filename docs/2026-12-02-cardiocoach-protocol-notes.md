# CardioCoach USB protocol — first capture (2026-12-02)

Captured on Bobby's laptop with HHD Device Monitoring Studio (trial) while the KORR app
(CardioCoach PC software 1.0.731.0) connected to the unit. No test was run yet: this capture
covers connect + idle only. The capture file is kept on the laptop, not in this repo.

## Link
- USB serial (FTDI FT232, VID:PID 0403:6001), appears as a COM port (COM4 on the laptop, COM3 on the shop PC).
- Speed: not confirmed yet. Strongest candidate 57600 (8N1) — to confirm from the SET_BAUD entry in the full capture.

## Message format (confirmed)
- `:` + 2-letter type + length byte (total bytes in message) + payload + checksum + `\r` (0x0D).
- Checksum = sum of every byte from `:` through the last payload byte, mod 256. Verified on 297/297 device messages.
- Length byte matters: some payloads contain 0x0D, so split by length, not by `\r`.

## What was seen
- Device -> PC `:Pg` (15 bytes) every ~0.5 s while idle. One byte counts up each message (sequence/timer).
- PC -> device `0x06` (ACK) after every message. Without the ACK the device keeps resending the same message,
  which is what our listener saw on 2026-12-02 when nothing answered.
- PC -> device `:AL` (6 bytes) at connect -> device answers with a list of `:Pl` info messages:
  serial `CP-1062`, firmware `1.00.33 d`, its clock `12/02/2026 16:12:37`, board `main-ctrak-06 02/06/20`, plus binary fields
  (likely calibration/config — unknown).
- PC -> device `:AV` with payload `P` -> device answers `:PV` (11 bytes, unknown meaning).

## Still unknown (needs the full self-test capture)
- How a test / breath streaming starts and what the breath messages look like.
- Calibration exchange.
- Which bytes are flow, O2, CO2, HR; units and scaling. Decode by lining up with the KORR CSV of the same test.

## 2026-12-03 — full self-test capture (first decode)

Capture: KORR 1.0.731.0 running a full treadmill VO2 test ("2 min run"), recorded with Device Monitoring Studio on COM7.
About 11,000 frames, all passing the checksum.

**Frame format correction:** the 4th byte is the *total frame length* (from `:` through CR), not the payload length.
Checksum = sum of all bytes from `:` through the payload, mod 256; then CR.

Message types seen (P = device to PC, A = PC to device):
`Pg` (15 bytes, ~2/s live status), `Ak` (17, PC to device, ~2/s), `AH` (8), `PJ` (42, one per 15-s row),
`AV`/`PV`, `AL`/`Pl` (device info), `AP`/`PP`, `AX`, `PS`, `AM`, `AQ`.

**`PJ` = one KORR CSV row.** 68 `PJ` frames matched the 68 exported CSV rows exactly. Payload is 18 big-endian 16-bit words:

| word | meaning | check |
|---|---|---|
| 0 | row number | 0..67 |
| 1 | VO2 mL/min | matches CSV |
| 2 | heart rate bpm | matches CSV |
| 3 | VE/VO2 x100 | matches CSV |
| 4 | flags (0x0200 during test, 0x0300 in recovery, 0 on first row) | |
| 5 | VCO2 mL/min | = CSV VCO2 mL/kg x weight |
| 6, 7 | unknown (about 16.9 and 3.2 x100 — possibly expired O2 % and CO2 %) | unconfirmed |
| 8 | VE/VCO2 x100 | matches CSV |
| 9 | volume breathed in the row, mL (= VE x 0.25 min) | derived |
| 10 | unknown | |
| 11 | VE L/min x100 | = VE/VO2 x VO2 |
| 12 | row length, s x10 (150) | |
| 13 | elapsed time, s x10 | matches CSV time |
| 14 | incline % x10 | 1.0 % |
| 15 | speed mph x10 | 3.2 at start |
| 16 | 0xFFF6 (unused) | |
| 17 | stage number | |

RER, calories and fat/CHO % in the CSV are computed by KORR from these (RER = VCO2/VO2).

Still to decode: `Pg` live fields, `Ak`/`AH` (what the PC must send to run a test), calibration and start/stop commands.
