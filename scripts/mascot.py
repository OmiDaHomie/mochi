"""Draws Mochi: the pixel mascot in every mood and flavour, and the app icons.

Run from the repo root after changing a colour or a frame:
    pip install pillow
    python scripts/mascot.py

Each sheet is 48 frames wide (80 ms a frame) and 8 moods tall, in 36x42 pixel cells.
src/components/MuseAvatar.tsx plays them.
"""

from PIL import Image


def hx(h):
    return tuple(int(h[i : i + 2], 16) for i in (1, 3, 5)) + (255,)


# out, shade, base, light, toast, toast2, nori, noriLight, eye, cheek
FL = {
    "kinako": (
        "#5a3a22",
        "#d9b98a",
        "#f0dcb6",
        "#fbf0d8",
        "#c98a4b",
        "#9c5f30",
        "#26332a",
        "#3f5142",
        "#2b1a10",
        "#e79a7c",
    ),
    "chocolate": (
        "#38201a",
        "#5f3626",
        "#7d4a34",
        "#9a6247",
        "#4a281c",
        "#371c13",
        "#e8d3ae",
        "#f6e8cc",
        "#160a07",
        "#b8694f",
    ),
    "matcha": (
        "#34451f",
        "#8fa75a",
        "#b3c67c",
        "#d3dfa3",
        "#6d8a3c",
        "#52702b",
        "#2b3a24",
        "#465a38",
        "#1c2611",
        "#d99a7a",
    ),
    "strawberry": (
        "#7a2f3a",
        "#e6a0a4",
        "#f5c4c4",
        "#fde3df",
        "#d8616c",
        "#b8414f",
        "#3d5a34",
        "#5b7d4c",
        "#3a1319",
        "#e2707b",
    ),
    "taro": (
        "#4b3a66",
        "#a996c9",
        "#c9b9e2",
        "#e4daf2",
        "#8570ad",
        "#6a5592",
        "#3a2f4d",
        "#564770",
        "#241a36",
        "#dc92b0",
    ),
    "midnight": (
        "#232d5c",
        "#4d60a3",
        "#6b80c4",
        "#98abe2",
        "#3d4d8c",
        "#303d75",
        "#d8b75e",
        "#f0d587",
        "#10142c",
        "#8a78c0",
    ),
    "sesame": (
        "#2f3035",
        "#65666c",
        "#84858b",
        "#a9aab0",
        "#4a4b51",
        "#3b3c42",
        "#e0d8c6",
        "#fbf6ea",
        "#121215",
        "#a8716a",
    ),
    "pistachio": (
        "#4d4a2a",
        "#c0c48c",
        "#dadfae",
        "#eef0d0",
        "#93a05a",
        "#748243",
        "#6b4329",
        "#8d5e3d",
        "#262512",
        "#e0a081",
    ),
    "creme-brulee": (
        "#5b3213",
        "#e0bd7c",
        "#f4dfa8",
        "#fdf2cf",
        "#c8701f",
        "#9d4d11",
        "#8a4a1c",
        "#b36a2e",
        "#2e1808",
        "#e59a6a",
    ),
}
W = 26
H = 29


def body(p, puff=2, sq=0, w=None):
    g = {}
    top = 11 + sq
    bot = 26
    if w is None:
        w = 1 if sq else 0
    ins = {0: 3, 1: 1, 2: 1}
    rows = {}
    for y in range(top, bot + 1):
        i = {0: 4, 1: 2, 2: 1}.get(y - top, 0)
        i = max(i, {0: 2, 1: 1}.get(bot - y, 0))
        rows[y] = (2 + i - w, 23 - i + w)
    B = {
        0: [],
        1: [(8, 15), (6, 17)],
        2: [(9, 14), (7, 16), (6, 17)],
        3: [(9, 14), (7, 16), (6, 17), (6, 17), (7, 16)],
        4: [(9, 14), (7, 16), (6, 17), (6, 17), (6, 17), (6, 17), (7, 16)],
        5: [(9, 14), (7, 16), (6, 17), (5, 18), (5, 18), (5, 18), (5, 18), (6, 17), (7, 16)],
    }[puff]
    pr = {}
    for k, r in enumerate(B):
        y = top - len(B) + 1 + k
        pr[y] = r
    M = {(x, y) for d in (rows, pr) for y, (a, b) in d.items() for x in range(a, b + 1)}
    o, sh, ba, li, t1, t2, n1, n2, ey, ck = map(hx, p)
    for x, y in M:
        e = any(q not in M for q in ((x - 1, y), (x + 1, y), (x, y - 1), (x, y + 1)))
        a, b = rows.get(y, (0, 0))
        if e:
            c = o
        elif y >= bot - 1 or (y in rows and x >= b - 2):
            c = sh
        elif y in rows and x == a + 1 and y < bot - 3:
            c = li
        else:
            c = ba
        g[x, y] = c
    # bubble: toasted crust on top, soft dough below
    n = len(pr)
    for k, (y, (a, b)) in enumerate(pr.items()):
        for x in range(a + 1, b):
            if g[x, y] == o:
                continue
            if k < max(2, n - 1):
                g[x, y] = t1 if x < b - 2 else t2
            else:
                g[x, y] = ba if x < b - 2 else sh
        if False:
            for x in range(a + 2, b - 1, 3):
                g[x, y] = t1
    if n > 2:
        y0 = min(pr)
        g[9, y0 + 1] = li
        g[8, y0 + 2 if n > 3 else y0 + 1] = li
    if pr:
        y = max(pr)
        a, b = pr[y]
        for x in range(a + 1, b):
            g[x, y + 1] = li if x < b - 3 else ba  # rim where it splits open
        g[a, y] = g[b, y] = t2
        for x in (a + 1, b - 1):
            g[x, y] = t1
    # belt of nori
    for y in range(21, 25):
        a, b = rows[y]
        for x in range(a, b + 1):
            g[x, y] = n1
        g[a, y] = g[b, y] = o
    a, b = rows[21]
    for x in range(a + 1, b):
        g[x, 21] = n2 if x < b - 2 else n1
    for x, y in ((5, 23), (9, 22), (12, 23), (16, 22), (19, 23)):
        g[x, y] = n2
    return g, top, (o, sh, ba, li, t1, t2, n1, n2, ey, ck)


def face(g, top, c, eyes="open", mouth="smile", dx=0):
    ey, ck, li = c[8], c[9], c[3]
    y = top + 3 + (1 if eyes != "up" else 1)
    for x in (7 + dx, 17 + dx):
        if eyes == "half":
            for d in ((0, 1), (1, 1), (0, 2), (1, 2)):
                g[x + d[0], y + d[1]] = ey
        elif eyes == "open":
            for d in ((0, 0), (1, 0), (0, 1), (1, 1), (0, 2), (1, 2)):
                g[x + d[0], y + d[1]] = ey
            g[x, y] = li if ey[0] < 120 else ey
        elif eyes == "up":
            for d in ((0, -1), (1, -1), (0, 0), (1, 0), (0, 1), (1, 1)):
                g[x + d[0], y + d[1]] = ey
            g[x + 1, y - 1] = li if ey[0] < 120 else ey
        elif eyes == "happy":
            for d in ((-1, 2), (0, 1), (1, 1), (2, 2)):
                g[x + d[0], y + d[1]] = ey
        elif eyes == "shut":
            for d in ((-1, 1), (0, 2), (1, 2), (2, 1)):
                g[x + d[0], y + d[1]] = ey
        elif eyes == "flat":
            for d in ((-1, 1), (0, 1), (1, 1), (2, 1)):
                g[x + d[0], y + d[1]] = ey
    if eyes != "flat" and mouth != "none":
        for x in (5, 6, 19, 20):
            g[x, y + 3] = ck
    m = {
        "smile": ((11, 2), (12, 3), (13, 3), (14, 2)),
        "o": ((12, 2), (13, 2), (12, 3), (13, 3)),
        "flat": ((12, 3), (13, 3)),
        "big": ((11, 2), (12, 2), (13, 2), (14, 2), (12, 3), (13, 3)),
    }[mouth]
    for x, d in m:
        g[x + dx, y + d] = ey


def put(g, pts, c):
    for q in pts:
        g[q] = c


def img(g, w=W, h=H, s=1):
    i = Image.new("RGBA", (w, h))
    for (x, y), c in g.items():
        if 0 <= x < w and 0 <= y < h:
            i.putpixel((x, y), c)
    return i.resize((w * s, h * s), 0) if s > 1 else i


# --- animation ---
AM = hx("#e58a4e")
Y = hx("#f3b25f")
CR = hx("#f6ecd8")
INK = hx("#8b6f55")
G = hx("#b3a898")
SH = (0, 0, 0, 60)
PW, PH, OX, OY = 36, 42, 5, 12


def fr(
    puff=3,
    sq=0,
    w=0,
    eyes="open",
    mouth="smile",
    dx=0,
    dy=0,
    x=0,
    fx=(),
    fl="kinako",
    prop=None,
    t=0,
    pal=None,
):
    p = pal or FL[fl]
    g, top, c = body(p, puff, sq, w)
    face(g, top, c, eyes, mouth, dx)
    if prop == "note":
        n = t
        for yy in range(20, 29):
            for xx in range(7, 19):
                g[xx, yy + n] = c[0] if yy in (20, 28) or xx in (7, 18) else CR
        put(g, [(q, 22 + n) for q in range(9, 16)] + [(q, 24 + n) for q in range(9, 14)], INK)
        put(g, [(14, 25 + n), (15, 26 + n), (16, 25 + n), (17, 24 + n)][:3], AM)
        put(g, [(6, 23 + n), (6, 24 + n), (19, 23 + n), (19, 24 + n)], c[0])
        put(g, [(7, 23 + n), (7, 24 + n), (18, 23 + n), (18, 24 + n)], c[3])
    if prop == "keys":
        for yy in range(24, 29):
            for xx in range(3, 23):
                g[xx, yy] = hx("#3a352f")
        lit = (t * 5 + 1) % 8
        for i, xx in enumerate(range(5, 21, 2)):
            g[xx, 25] = AM if i == lit else hx("#cfc4b5")
            g[xx + 1, 27] = hx("#8f8577")
        a, b = ((23, 24), (24, 23), (23, 23), (24, 24))[t % 4]
        put(g, [(7, a), (8, a), (17, b), (18, b)], c[3])
    o = {}
    r = max(0, -dy // 2)
    if not prop == "keys":
        for xx in range(3 - w + r, 23 + w - r):
            o[xx + OX, 27 + OY] = SH
    for (a, b), k in g.items():
        o[a + OX + x, b + OY + dy] = k
    for a, b, k in fx:
        o[a + OX, b + OY] = k
    return o


def spark(cx, cy, k, c=AM):
    if k == 0:
        return [(cx, cy, c)]
    if k == 1:
        return [(cx + a, cy + b, c) for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))]
    if k == 2:
        return [(cx + a, cy + b, c) for a, b in ((2, 0), (-2, 0), (0, 2), (0, -2))]
    return []


def idle(glance=True):
    F = []
    for i in range(48):
        d = dict(sq=1 if (i % 24) >= 12 else 0, eyes="open", dx=0)
        if i in (18, 20, 42, 44):
            d["eyes"] = "half"
        if i in (19, 43):
            d["eyes"] = "shut"
        if glance and 27 <= i < 33:
            d["dx"] = -1
        if glance and 33 <= i < 39:
            d["dx"] = 1
        F.append(d)
    return F


def done():
    F = [dict(puff=5, sq=1, w=1, eyes="shut", mouth="flat")] * 1 + [
        dict(puff=5, sq=2, w=1, eyes="shut", mouth="flat")
    ] * 3
    pop = [(12, 2), (6, 4), (17, 3), (4, 8), (20, 8)]
    for i, dy in enumerate((-3, -6, -8, -9, -9, -8, -6, -3)):
        fx = []
        for j, (a, b) in enumerate(pop):
            v = (-1.1, -0.6, 0.7, -1.5, 1.5)[j]
            yy = b - 6 + round(-1.8 * i + 0.42 * i * i)
            xx = round(a + v * i * 1.1)
            if -OX <= xx < PW - OX and -OY <= yy < PH - OY and i < 7:
                fx.append((xx, yy, (AM, Y, AM, Y, AM)[j]))
        F.append(
            dict(
                puff=(5, 2, 2, 3, 3, 3, 3, 3)[i],
                sq=-1,
                w=-1 if i in (0, 1, 7) else 0,
                eyes="happy",
                mouth="big",
                dy=dy,
                fx=fx,
            )
        )
    F += (
        [dict(sq=2, w=1, eyes="happy", mouth="big", puff=2)] * 2
        + [dict(sq=1, w=1, eyes="happy", mouth="big")]
        + [dict(sq=-1, w=0, puff=4, eyes="happy", mouth="big")] * 2
        + [dict(eyes="happy", mouth="big")]
    )
    for i in range(16):
        F.append(
            dict(
                sq=0 if i % 8 < 4 else 1,
                eyes="happy",
                mouth="big",
                fx=spark(1, 4, i // 2 - 0) + spark(25, 2, i // 2 - 3),
            )
        )
    F += [dict(eyes="half")] * 1
    return F


def moods():
    """48-frame loops, one per mood"""
    M = {}
    M["idle"] = idle()
    M["listening"] = [
        dict(
            eyes="open" if i % 48 not in (40, 41) else "shut",
            mouth="o" if i % 16 < 8 else "flat",
            sq=1 if i % 16 >= 8 else 0,
            x=0,
            fx=waves(i % 16),
        )
        for i in range(48)
    ]
    M["thinking"] = [
        dict(
            puff=(3, 3, 4, 4, 5, 5, 5, 5, 5, 4, 4, 3)[i // 2 % 12],
            sq=0 if i % 24 < 14 else 1,
            eyes="up",
            mouth="flat",
            dx=-1 if i < 24 else 1,
        )
        for i in range(48)
    ]
    M["working"] = [
        dict(
            puff=3 + (i % 16 >= 8),
            eyes="shut" if i == 30 else "open",
            mouth="flat",
            prop="keys",
            t=i // 2,
            dx=-1 if i % 24 < 12 else 1,
        )
        for i in range(48)
    ]
    M["approval"] = [
        dict(
            eyes="shut" if i in (20, 44) else "open",
            mouth="flat",
            prop="note",
            t=-1 if i % 24 in (2, 3, 6, 7) else 0,
            sq=0,
        )
        for i in range(48)
    ]
    d = done()
    M["happy"] = (d + [dict(eyes="happy", mouth="big")] * 48)[:48]
    M["sleeping"] = [
        dict(
            puff=1 if i % 48 < 24 else 2,
            sq=3 if i % 48 < 24 else 2,
            w=1,
            eyes="shut",
            mouth="flat",
            fx=zed(i),
        )
        for i in range(48)
    ]
    M["offline"] = [dict(puff=0, sq=2, w=1, eyes="flat", mouth="flat", pal=OFF)] * 48
    return M


def waves(i):
    r = []
    k = i // 4
    L = [[(3, 8), (2, 9), (2, 10)], [(1, 6), (0, 7), (-1, 8), (-1, 9), (-1, 10)]]
    for j in range(2):
        if k > j and k < 3 + j:
            r += [(a, b, AM) for a, b in L[j]] + [(25 - a, b, AM) for a, b in L[j]]
    return r


def zed(i):
    Z = ((0, 0), (1, 0), (2, 0), (3, 0), (2, 1), (1, 2), (0, 3), (1, 3), (2, 3), (3, 3))
    z = ((0, 0), (1, 0), (2, 0), (1, 1), (0, 2), (1, 2), (2, 2))
    k = i // 6
    r = []
    if k < 4:
        r = [(20 + k // 2 + a, 8 - k + b, G) for a, b in z]
    elif k < 7:
        r = [(22 + (k - 4) // 2 + a, 3 - (k - 4) + b, G) for a, b in Z]
    return r


OFF = (
    "#4a4540",
    "#8d867c",
    "#a9a298",
    "#bdb6ab",
    "#7d766d",
    "#69635b",
    "#35332f",
    "#4b4843",
    "#2b2825",
    "#a9a298",
)


MOODS = ("idle", "listening", "thinking", "working", "approval", "happy", "sleeping", "offline")


def frame(d, fl, s=1):
    return img(fr(**{**d, "fl": fl}), PW, PH, s)


def sheet(fl):
    S = Image.new("RGBA", (PW * 48, PH * len(MOODS)))
    M = moods()
    for r, n in enumerate(MOODS):
        for i, d in enumerate(M[n]):
            S.paste(frame(d, fl), (i * PW, r * PH))
    return S


TINY = """
.....oooo.......
....ottTTo......
..oolllttooo....
.olllbbbbbbbo...
.olbbbbbbbbso...
olbebbbbbebbso..
olbebbbbbebbso..
olcbbeebbbcbso..
olbbbbbbbbbsso..
onnnnnnnnnnnno..
onnNnnnNnnnNno..
osssssssssssso..
.oooooooooooo...
"""


def tiny():
    o, sh, ba, li, t1, t2, n1, n2, ey, ck = map(hx, FL["kinako"])
    key = dict(o=o, s=sh, b=ba, l=li, t=t1, T=t2, n=n1, N=n2, e=ey, c=ck)
    I = Image.new("RGBA", (16, 16))
    for y, row in enumerate(TINY.strip().splitlines()):
        for x, ch in enumerate(row):
            if ch in key:
                I.putpixel((x + 1, y + 2), key[ch])
    return I


def still(fl, s):
    """The resting pose, cropped to the character."""
    return frame(dict(), fl).crop((OX, OY - 1, OX + 26, OY + 28)).resize((26 * s, 29 * s), 0)


def icon_png(size):
    if size < 24:
        return tiny().resize((size, size), 0)
    c = still("kinako", 1)
    c = c.crop(c.getbbox())
    s = max(1, size // max(c.size))
    I = Image.new("RGBA", (size, size))
    c = c.resize((c.width * s, c.height * s), 0)
    I.paste(c, ((size - c.width) // 2, (size - c.height) // 2))
    return I


def icon_svg(size):
    c = still("kinako", 1)
    c = c.crop(c.getbbox())
    u = size * 0.6 / max(c.size)
    r = []
    ox, oy = (size - c.width * u) / 2, (size - c.height * u) / 2
    for y in range(c.height):
        x = 0
        while x < c.width:
            p = c.getpixel((x, y))
            e = x
            while e < c.width and c.getpixel((e, y)) == p:
                e += 1
            if p[3] == 255:
                r.append(f'<path fill="#%02x%02x%02x" d="M{x} {y}h{e-x}v1h-{e-x}z"/>' % p[:3])
            x = e
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}" width="{size}" height="{size}" shape-rendering="crispEdges">'
        f'<rect width="{size}" height="{size}" fill="#161311"/><g transform="translate({ox:.2f} {oy:.2f}) scale({u:.4f})">'
        + "".join(r)
        + "</g></svg>\n"
    )


if __name__ == "__main__":
    import io, struct

    for k in FL:
        still(k, 8).save(f"public/mochi-{k}.webp", lossless=True)
        sheet(k).save(f"public/mochi-{k}-sheet.webp", lossless=True, quality=100, method=6)
    for n in (192, 512):
        open(f"public/icon-{n}.svg", "w").write(icon_svg(n))
    # .ico with every size drawn on its own, so none is a blurry scale of another
    P = []
    for n in (16, 24, 32, 48, 64, 128, 256):
        b = io.BytesIO()
        icon_png(n).save(b, "PNG")
        P.append((n, b.getvalue()))
    off = 6 + 16 * len(P)
    out = struct.pack("<HHH", 0, 1, len(P))
    for n, d in P:
        out += struct.pack("<BBBBHHII", n % 256, n % 256, 0, 0, 1, 32, len(d), off)
        off += len(d)
    open("desktop/mochi.ico", "wb").write(out + b"".join(d for _, d in P))
