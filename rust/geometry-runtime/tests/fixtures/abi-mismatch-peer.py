#!/usr/bin/env python3
# SPDX-License-Identifier: MPL-2.0
"""Fault peer only: answers the ABI query with an unsupported version."""
import struct
import sys

source, sink = sys.stdin.buffer, sys.stdout.buffer
while True:
    header = source.read(4)
    if not header:
        break
    body = source.read(struct.unpack('<I', header)[0])
    version, request, opcode = struct.unpack('<III', body[:12])
    if opcode != 0:
        raise AssertionError(opcode)
    response = struct.pack('<IIiI', version, request, 0, 2)
    sink.write(struct.pack('<I', len(response)) + response)
    sink.flush()
