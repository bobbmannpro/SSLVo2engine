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

## 2026-12-03 — commands and live message (second pass on the same capture)

Code: `server/cc_protocol.py` (frame parser/builder, `decode_pj`, `decode_pg`). Checks run on the capture:
all 68 `PJ` rows decode to the same time, HR, VO2, VO2/kg, VE/VO2, VE/VCO2 and RER as KORR's CSV (0 mismatches),
and frames rebuilt by the code are byte-identical to the ones KORR sent.

**`PJ` additions:** word 10 = breathing rate x10 (so tidal volume = VE / rate); word 4 high byte 3 = recovery row.

**`Pg` live status (device, ~2/s), 9 payload bytes:**
VO2 mL/min (u16) · heart rate x10 (u16, echo of what the PC sent) · seconds in the current state (u16) ·
phase byte (0 none, 2 test, 3 recovery) · state byte · 0.
States seen: 1 idle, 2 warm-up (~90 s), 3 then 4 calibration (~60 s), 6 ready/waiting for start, 7 test running, 9 finished.

**How KORR runs a test (PC -> device):**

| step | frame | notes |
|---|---|---|
| connect | `AX`, `AP` + "PS" + date/time bytes, `AL` | device answers `PP` (serial) and the `Pl` info list |
| idle | `AV 50` every ~15 s | device answers `PV 01 00 21 64 20` |
| set up client | `AQ` + 18 bytes | age (byte 3), sex (byte 4, 1 = male), byte 10 = 0x98 (looks like weight in half-kg: 152 = 76 kg — unconfirmed), height cm (byte 13). Device answers `PS 01` and walks through states 2 -> 3 -> 4 -> 6 on its own (`PS 0d`, `PS 02`) |
| start | `AM 01` | device answers `PS 0a` + readings (includes 743 — probably barometric pressure mmHg — unconfirmed), state 7 |
| during test | `Ak` ~2/s: incline x10, speed x10, 0xFFF6, stage index, `02 00 ff` | the PC tells the device the current stage; the device copies it into each `PJ` row |
| | `AH` + heart rate x10, ~1/s | **heart rate comes from the PC** (KORR reads the strap), not from the CardioCoach |
| stop | `AM 02` | recovery; `PS 05`; rows keep coming with VO2 0 once the mask is off |
| end | `AM 03` | `PS 06` + test id ("000608"), `PS 0c`, state 9 |

The PC sends one 0x06 byte after each device frame.

**Not tested:** nothing here has been sent to the device by our own software yet. The first live step should be
listen-only next to KORR, then a dry run with no client.

## 2026-12-03 — second-opinion review (Gemini "Hydrogen") and what it changed

A review packet (this decode, the analysis code, the evidence claims) was given to a second AI model. Its answers
were then checked against the capture. Results for the protocol:

**Now confirmed by calculation (was a guess):**
- `PJ` words 6 and 7 are expired O2 % and CO2 % x100. Using them with word 11 (VE) in the Haldane equations
  reproduces VCO2 (word 5) with a constant volume factor of 0.894 (SD 0.001 over 57 rows) and VO2 (word 1)
  with a constant factor of about 0.88 when inspired O2 is taken as 20.73 %.
- That inspired value is in the `PS 0a` reply: 0x081D / 0x0819 = 20.77 / 20.73 = the device's own room-air O2
  reading at calibration. So the device uses its measured room air, not a fixed 20.93 %.
- `AP` payload after "PS" is day, month, year-2000, seconds, minutes, hours: `03 0c 1a 18 1c 09` = 3 Dec 2026
  09:28:24, which matches the clock string the device returned in `Pl 04`.
- `PJ` word 10 as breathing rate x10: tidal volumes come out at 1.1 to 2.6 L across the test, which is plausible.

**Still unconfirmed:**
- `AQ` byte 10 (0x98 = 152) as weight. Half-kg rounding fits (76.2 kg -> 152) but one test cannot prove it.
  Capture `AQ` with two or three made-up weights to settle it.
- `PS 0a` values 187/219 and 354/370 (possibly temperatures x10), 54/69, 211/252.
- The exact gas-volume conditions behind the 0.88-0.89 factor.
- Baud rate. The reviewer suggested the "9400" string in `Pl 01` might relate to it; that is a guess.

**Reviewer error:** it said word 11 falls to 0x0240 in recovery rows. It is word 10 that holds 576 (the last
breathing rate, frozen); word 11 (VE) is 0 there.

**Advice taken for the first live experiments:** read-only polls (`AL`, `AV`) before anything else; a room-air
dry run before any person; log every `PS` and `Pl` frame before and after to confirm nothing stored in the
device changed.
