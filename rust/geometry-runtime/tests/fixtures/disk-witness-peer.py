#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Fault peer only: serves both rational pipe witnesses with their analytic
volumes, then meshes the curved pipe as the adjacent `mode` file says. Never
numerical SDK evidence."""
from math import pi
from pathlib import Path
import struct
import sys

mode = Path(__file__).with_name('mode').read_text()
STRAIGHT = (-0.25, -0.25, 0.0), (0.25, 0.25, 5.0)
CURVED = {
    'sound': ((0.0, 0.0, -0.25), (4.25, 4.25, 0.25)),
    'misplaced': STRAIGHT,
    'truncated': ((0.0, 1.0, -0.25), (4.25, 4.25, 0.25)),
    'empty': None,
}[mode]
CURVED_RECIPE_BYTES = 200  # Three weighted controls; the straight pipe has two.
source, sink = sys.stdin.buffer, sys.stdout.buffer
slot = 0
curved = False  # The pipe under test; each is released before the next one.


def handle():
    global slot
    slot += 1
    return struct.pack('<QII', 1, slot, 1)


while True:
    header = source.read(4)
    if not header:
        break
    body = source.read(struct.unpack('<I', header)[0])
    version, request, opcode = struct.unpack('<III', body[:12])
    corners = CURVED if curved else STRAIGHT
    if opcode == 0:
        data = struct.pack('<I', 1)
    elif opcode == 1:
        data = struct.pack('<Q', 1)
    elif opcode == 12:
        data = struct.pack('<II', 1, 1 | 2 | 8 | 32)
    elif opcode == 13:
        curved = struct.unpack('<I', body[24:28])[0] == CURVED_RECIPE_BYTES
        data = struct.pack('<Q', 7)
    elif opcode in (8, 14):
        data = b''
    elif opcode in (9, 15):
        data = handle()
    elif opcode == 6:
        data = struct.pack('<d', pi * 0.0625 * (2 * pi if curved else 5))
    elif opcode == 7:
        data = struct.pack('<I', 1)
    elif opcode == 19:
        data = struct.pack('<I', corners is None)
    elif opcode == 10:
        data = struct.pack('<IIIIII', *((3, 1, 1, 0, 0, 0) if corners else (0,) * 6))
    elif opcode == 11:
        stream, offset, count = struct.unpack('<III', body[36:48])
        if stream == 1:
            low, high = corners
            data = struct.pack('<9d', *low, *high, *high)
        else:
            data = bytes(count * (8 if stream == 4 else 4))
    else:
        raise AssertionError(opcode)
    response = struct.pack('<III', version, request, 0) + data
    sink.write(struct.pack('<I', len(response)) + response)
    sink.flush()
