# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (c) 2026 Oliver Gardiner
"""Draws the app's icons (icons/icon-192.png, icons/icon-512.png): a knob
with a pointer on a dark square, made here with no third-party art. The
square fills the icon, and the knob keeps inside the middle 80 %, so the
icons can also be masked (Android's adaptive icons). Run from the
repository root: python tools/make-icons.py"""
import math, struct, zlib

BG = (34, 36, 42)
RING = (242, 193, 78)
FACE = (58, 61, 70)
MARK = (250, 250, 250)

def colour_at(x, y):
    """The colour at (x, y) in a unit square, centre (0.5, 0.5)."""
    dx, dy = x - 0.5, y - 0.5
    r = math.hypot(dx, dy)
    # The pointer, down and to the left: the knob at the start of its travel.
    ang = math.radians(-135)
    ux, uy = math.sin(ang), -math.cos(ang)
    along = dx * ux + dy * uy
    across = abs(dx * uy - dy * ux)
    if 0.06 < along < 0.26 and across < 0.028 and r < 0.27:
        return MARK
    if r < 0.27:
        return FACE
    if r < 0.33:
        return RING
    # Scale ticks round the ring, from 7 to 5 o'clock.
    if 0.355 < r < 0.395:
        a = math.degrees(math.atan2(dx, -dy))
        for t in range(11):
            ta = -135 + t * 27
            if abs(a - ta) < 2.2:
                return RING
    return BG

def png(size, path):
    ss = 4
    rows = []
    for py in range(size):
        row = bytearray([0])
        for px in range(size):
            acc = [0, 0, 0]
            for sy in range(ss):
                for sx in range(ss):
                    c = colour_at((px + (sx + 0.5) / ss) / size, (py + (sy + 0.5) / ss) / size)
                    acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]
            row += bytes(v // (ss * ss) for v in acc)
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data) & 0xFFFFFFFF)
    out = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)) \
        + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as f:
        f.write(out)

for s in (192, 512):
    png(s, f"icons/icon-{s}.png")
print("icons written")
