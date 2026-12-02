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
