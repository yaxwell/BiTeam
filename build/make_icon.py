#!/usr/bin/env python3
"""Generate the app icon with zero external dependencies.

Writes build/icon.png (1024²), build/icon.iconset/*, build/icon.icns (macOS)
and build/icon.ico (Windows). Pure-stdlib PNG encoder so this works offline.
"""
import os
import struct
import subprocess
import sys
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))
SIZE = 1024


def png_bytes(width, height, rgba_rows):
    def chunk(tag, data):
        c = struct.pack(">I", len(data)) + tag + data
        return c + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    raw = b"".join(b"\x00" + row for row in rgba_rows)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    return (b"\x89PNG\r\n\x1a\n"
            + chunk(b"IHDR", ihdr)
            + chunk(b"IDAT", zlib.compress(raw, 9))
            + chunk(b"IEND", b""))


def lerp(a, b, t):
    return int(round(a + (b - a) * t))


def draw(size):
    """Rounded square in the jishangtech palette: orange field, dark dots."""
    # brand tokens: --o400 #FF8A3E -> --o500 #FF6A00, dots in --plate #100D09
    top = (255, 138, 62)
    bottom = (255, 106, 0)
    ink = (16, 13, 9)
    radius = size * 0.225
    # dots: (cx, cy, r) in 0..1 of the inner area, matching the in-app logo
    dots = [(0.355, 0.345, 0.135), (0.655, 0.395, 0.108), (0.455, 0.665, 0.108)]

    rows = []
    for y in range(size):
        row = bytearray()
        for x in range(size):
            # rounded-rect mask (superellipse-ish via corner distance)
            cx = min(max(x, radius), size - 1 - radius)
            cy = min(max(y, radius), size - 1 - radius)
            dx, dy = x - cx, y - cy
            inside = (dx * dx + dy * dy) <= radius * radius

            if not inside:
                row += bytes((0, 0, 0, 0))
                continue

            t = y / max(1, size - 1)
            r = lerp(top[0], bottom[0], t)
            g = lerp(top[1], bottom[1], t)
            b = lerp(top[2], bottom[2], t)

            # dots with soft edge
            for (px, py, pr) in dots:
                ddx = (x / size - px)
                ddy = (y / size - py)
                dist = (ddx * ddx + ddy * ddy) ** 0.5
                if dist <= pr:
                    a = min(1.0, (pr - dist) / (pr * 0.045))
                    r = lerp(r, ink[0], a)
                    g = lerp(g, ink[1], a)
                    b = lerp(b, ink[2], a)
            row += bytes((r, g, b, 255))
        rows.append(bytes(row))
    return png_bytes(size, size, rows)


def main():
    os.makedirs(HERE, exist_ok=True)
    master = draw(SIZE)
    master_path = os.path.join(HERE, "icon.png")
    with open(master_path, "wb") as f:
        f.write(master)
    print("wrote", master_path, len(master), "bytes")

    # ---- .ico (PNG-in-ICO, supported since Vista) ----
    ico_sizes = [16, 32, 48, 64, 128, 256]
    payloads = []
    for s in ico_sizes:
        payloads.append((s, draw(s)))

    header = struct.pack("<HHH", 0, 1, len(payloads))
    offset = 6 + 16 * len(payloads)
    entries = b""
    blobs = b""
    for s, data in payloads:
        entries += struct.pack("<BBBBHHII", s % 256, s % 256, 0, 0, 1, 32, len(data), offset)
        offset += len(data)
        blobs += data
    ico_path = os.path.join(HERE, "icon.ico")
    with open(ico_path, "wb") as f:
        f.write(header + entries + blobs)
    print("wrote", ico_path)

    # ---- .icns (macOS) ----
    if sys.platform == "darwin":
        iconset = os.path.join(HERE, "icon.iconset")
        os.makedirs(iconset, exist_ok=True)
        for s in (16, 32, 128, 256, 512):
            for scale in (1, 2):
                px = s * scale
                name = "icon_%dx%d%s.png" % (s, s, "@2x" if scale == 2 else "")
                src = os.path.join(HERE, "_tmp_%d.png" % px)
                with open(src, "wb") as f:
                    f.write(draw(px))
                subprocess.run(["sips", "-z", str(px), str(px), src, "--out",
                                os.path.join(iconset, name)],
                               stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
                os.remove(src)
        icns = os.path.join(HERE, "icon.icns")
        r = subprocess.run(["iconutil", "-c", "icns", iconset, "-o", icns],
                           capture_output=True, text=True)
        if r.returncode == 0:
            print("wrote", icns)
        else:
            print("icns failed:", r.stderr[:300])


if __name__ == "__main__":
    main()
