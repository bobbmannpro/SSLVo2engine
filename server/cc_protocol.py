"""CardioCoach USB serial protocol - what has been decoded so far (see docs/2026-12-02-cardiocoach-protocol-notes.md).

Frame:  ':' + 2-letter type + LEN + payload + CHECKSUM + CR
  LEN      = total frame length in bytes, from ':' through CR
  CHECKSUM = sum of every byte from ':' through the end of the payload, mod 256
Types starting with 'P' come from the device, 'A' from the PC. The PC answers each device frame with one 0x06 byte.

Decoding (device -> numbers) is checked against a real KORR test. Building PC -> device frames is here for
reference and for the simulator only: nothing in the app sends commands to a real CardioCoach yet.
"""
import struct

ACK = b'\x06'
STATES = {1: 'idle', 2: 'warm-up', 3: 'calibrating', 4: 'calibrating', 6: 'ready', 7: 'test', 9: 'finished'}

def build(ftype, payload=b''):
    body = b':' + ftype.encode() + bytes([len(payload) + 6]) + payload
    return body + bytes([sum(body) % 256]) + b'\r'

def parse_stream(data):
    """Yield (offset, type, payload) for every valid frame found in a byte string (other bytes are skipped)."""
    i = 0
    while True:
        i = data.find(b':', i)
        if i < 0 or i + 5 > len(data):
            return
        t, n = data[i + 1:i + 3], data[i + 3]
        end = i + n
        if n >= 6 and end <= len(data) and data[end - 1] == 0x0d and t.isalpha() and sum(data[i:end - 2]) % 256 == data[end - 2]:
            yield i, t.decode(), data[i + 4:end - 2]
            i = end
        else:
            i += 1

def _s(v):  # 0xFFF6 (-10) and 0xFFFF mean "no value"
    return None if v >= 0xFFF0 else v

def decode_pg(p):
    """Live status, sent about twice a second."""
    vo2, hr10, secs = struct.unpack('>HHH', p[:6])
    return {'vo2': vo2, 'hr': hr10 / 10.0, 'stateSeconds': secs, 'recovery': p[6] == 3, 'state': p[7], 'stateName': STATES.get(p[7], str(p[7]))}

def decode_pj(p, weight_kg=None):
    """One 15-second result row. Returns the same keys the app uses for a KORR CSV row."""
    w = struct.unpack('>18H', p[:36])
    vo2, hr, vco2, ve, rr = w[1], w[2], w[5], w[11] / 100.0, w[10] / 10.0
    spd, inc = _s(w[15]), _s(w[14])
    r = {'row': w[0], 't': int(w[13] / 10), 'hr': hr, 'vo2': vo2, 'vco2': vco2, 've': ve,
         'veVo2': w[3] / 100.0, 'veVco2': w[8] / 100.0, 'rr': rr if vo2 else None,
         'vt': round(ve / rr * 1000, 1) if vo2 and rr else None,
         'rer': round(vco2 / vo2, 3) if vo2 else 0.0,
         'speed': None if spd is None else spd / 10.0, 'incline': None if inc is None else inc / 10.0,
         'stage': _s(w[17]), 'recovery': (w[4] >> 8) == 3,
         'feO2': w[6] / 100.0, 'feCO2': w[7] / 100.0}   # unconfirmed guess: expired O2 % and CO2 %
    if weight_kg:
        r['vo2kg'] = round(vo2 / weight_kg, 2); r['vco2kg'] = round(vco2 / weight_kg, 2)
    return r

# ---- PC -> device frames, as KORR sends them (reference only; not used against a real device) ----
def cmd_poll():            return build('AV', b'\x50')            # every ~15 s while idle -> device answers PV
def cmd_info():            return build('AL')                     # -> a list of Pl frames (serial, firmware, ...)
def cmd_start_test():      return build('AM', b'\x01')            # device goes to state 7
def cmd_stop_to_recovery():return build('AM', b'\x02')
def cmd_end_test():        return build('AM', b'\x03')            # -> PS 06 + test id
def cmd_heart_rate(bpm):   return build('AH', struct.pack('>H', int(round(bpm * 10))))
def cmd_stage(incline_pct, speed_mph, stage_index):
    return build('Ak', struct.pack('>HHHH', int(round(incline_pct * 10)), int(round(speed_mph * 10)), 0xFFF6, stage_index) + b'\x02\x00\xff')
