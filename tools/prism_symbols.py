#!/usr/bin/env python3
"""PRISM Symbols: the characters Play has no drawing for, regular and bold.

Arrows, shapes, signs, the emoji PRISM and MetaCube use (one colour each: they take the text's colour),
and the flags of the stations (in their colours). Every glyph is drawn here, in code, to Play's measures.

    pip install fonttools skia-pathops
    python tools/prism_symbols.py

writes fonts/PRISM-Symbols-Regular.ttf + -Bold.ttf and the matching unicode-range in src/ui/styles/main.css
and programs/bathymetric-flight/flight.css. Those two declare the files under the family name 'Play', so
every page and every text set in Play gets them.

A new character: a function below with its @sym or @pic line, then run this. tests/unit/play-font.spec.mjs
fails while the sources show a character neither font has.

SIL Open Font License 1.1 (fonts/PRISM-Symbols-OFL.txt): a few glyphs reuse Play's outlines.
"""
import math
import os
import re

from fontTools.fontBuilder import FontBuilder
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.roundingPen import RoundingPen
from fontTools.pens.transformPen import TransformPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from pathops import LineCap, LineJoin, Path, PathOp, op

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
COPYRIGHT = (
    'Copyright ©2006-2026 International Commission for the Scientific Exploration of the Mediterranean Sea '
    '(CIESM Monaco - Paris). Author: Kaveh Rassoulzadegan. '
    'Some glyphs reuse outlines of Play: Copyright (c) 2011, Jonas Hecksher, Playtypes, e-types AS '
    "(lasse@e-types.com), with Reserved Font Name 'Play', 'Playtype', 'Playtype Sans'."
)
LICENCE = 'This Font Software is licensed under the SIL Open Font License, Version 1.1.'
LICENCE_URL = 'https://openfontlicense.org'
VERSION = 'Version 1.000'

# Play's measures: cap height 649, x-height 484, math axis 315, line 937 / -220
AXIS = 315
FACES = {
    'Regular': {'weight': 400, 'T': 67, 'V': 81, 'w': 2.1},  # T: its + and - bars; V: its < arm, measured vertically
    'Bold': {'weight': 700, 'T': 101, 'V': 111, 'w': 3.3},  # w: an icon's line, on the 24 grid below
}

# ---- where a drawing's coordinates land ----
GRID = (760 / 24, 120, -65)  # an icon: 24 x 24 grid, y up, 760 units, centred on the math axis, 1000 wide
UNITS = (1, 0, 0)  # a sign: font units
_space, _rotate, _about = GRID, 0, (12, 12)


def use(space=None, rotate=0, about=(12, 12)):
    global _space, _rotate, _about
    if space is not None:
        _space = space
    _rotate, _about = rotate, about


def P(p):
    x, y = p
    if _rotate:
        a = math.radians(_rotate)
        c, s = math.cos(a), math.sin(a)
        dx, dy = x - _about[0], y - _about[1]
        x, y = _about[0] + dx * c - dy * s, _about[1] + dx * s + dy * c
    k, x0, y0 = _space
    return (x0 + k * x, y0 + k * y)


# ---- shapes ----
def path(start, segs, closed=True):
    out = Path()
    pen = out.getPen()
    pen.moveTo(P(start))
    for seg in segs:
        if seg[0] == 'q':
            pen.qCurveTo(P(seg[1]), P(seg[2]))
        else:
            pen.lineTo(P(seg))
    if closed:
        pen.closePath()
    else:
        pen.endPath()
    return out


def poly(pts):
    return path(pts[0], pts[1:])


def toward(a, b, d):
    t = min(d / math.dist(a, b), 0.5)
    return (a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t)


def rpoly(pts, r, closed=True):
    """A polyline whose corners curve, r along each side (a list: per corner). Play's curves: tight, between straight sides."""
    n = len(pts)
    rs = r if isinstance(r, (list, tuple)) else [r] * n
    segs = []
    if closed:
        first = toward(pts[0], pts[1], rs[0]) if rs[0] else pts[0]
        for i in range(1, n + 1):
            v, k = pts[i % n], rs[i % n]
            if k:
                segs.append(toward(v, pts[i - 1], k))
                segs.append(('q', v, toward(v, pts[(i + 1) % n], k)))
            else:
                segs.append(v)
        return path(first, segs, True)
    for i in range(1, n - 1):
        if rs[i]:
            segs.append(toward(pts[i], pts[i - 1], rs[i]))
            segs.append(('q', pts[i], toward(pts[i], pts[i + 1], rs[i])))
        else:
            segs.append(pts[i])
    segs.append(pts[-1])
    return path(pts[0], segs, False)


def rect(x0, y0, x1, y1):
    return poly([(x0, y0), (x0, y1), (x1, y1), (x1, y0)])


def rrect(x0, y0, x1, y1, r):
    return rpoly([(x0, y0), (x0, y1), (x1, y1), (x1, y0)], r, True)


def arc_segs(cx, cy, r, a0, a1, ry=None):
    ry = r if ry is None else ry
    n = max(1, math.ceil(abs(a1 - a0) / 45))
    d = math.radians(a1 - a0) / n
    segs, a = [], math.radians(a0)
    k = 1 / math.cos(d / 2)
    for _ in range(n):
        m, e = a + d / 2, a + d
        segs.append(('q', (cx + r * k * math.cos(m), cy + ry * k * math.sin(m)), (cx + r * math.cos(e), cy + ry * math.sin(e))))
        a = e
    return segs


def circle(cx, cy, r, ry=None):
    return path((cx + r, cy), arc_segs(cx, cy, r, 0, 360, ry), True)


def arc(cx, cy, r, a0, a1):
    return path((cx + r * math.cos(math.radians(a0)), cy + r * math.sin(math.radians(a0))), arc_segs(cx, cy, r, a0, a1), False)


def curve(fn, n=48):
    """The open polyline through fn(0..1)"""
    return path(fn(0), [fn(i / n) for i in range(1, n + 1)], False)


def stroked(p, w, join=LineJoin.MITER_JOIN, cap=LineCap.BUTT_CAP):
    q = Path(p)
    q.stroke(w * _space[0], cap, join, 8)
    q.convertConicsToQuads()
    q.simplify(fix_winding=True, keep_starting_points=False)
    return q


def line(pts, w):
    return stroked(path(pts[0], pts[1:], False), w)


def bar_v(x, y0, y1, w):
    return rect(x - w / 2, y0, x + w / 2, y1)


def bar_h(y, x0, x1, w):
    return rect(x0, y - w / 2, x1, y + w / 2)


def square(x, y, s):
    """Play's dots are square"""
    return rect(x - s / 2, y - s / 2, x + s / 2, y + s / 2)


def at_angles(cx, cy, r, angles):
    return [(cx + r * math.cos(math.radians(a)), cy + r * math.sin(math.radians(a))) for a in angles]


def mirrored(pts, c=12):
    return [(2 * c - x, y) for x, y in reversed(pts)]


class G:
    """A glyph under construction: add, cut, keep in order."""

    def __init__(self, *parts):
        self.p = Path()
        self.add(*parts)

    def add(self, *parts):
        for q in parts:
            self.p = op(self.p, q, PathOp.UNION, fix_winding=True, keep_starting_points=False)
        return self

    def cut(self, *parts):
        for q in parts:
            self.p = op(self.p, q, PathOp.DIFFERENCE, fix_winding=True, keep_starting_points=False)
        return self

    def keep(self, q):
        self.p = op(self.p, q, PathOp.INTERSECTION, fix_winding=True, keep_starting_points=False)
        return self


# ---- Play's own outlines, for the few glyphs that must be Play's ----
_play = {}


def play_font(f):
    face = 'Bold' if f['weight'] == 700 else 'Regular'
    if face not in _play:
        font = TTFont(os.path.join(ROOT, 'fonts', f'Play-{face}.ttf'))
        _play[face] = (font, font.getGlyphSet(), font.getBestCmap())
    return _play[face]


def play(ch, f, dx=0, dy=0, s=1):
    _, gs, cmap = play_font(f)
    out = Path()
    gs[cmap[ord(ch)]].draw(TransformPen(out.getPen(glyphSet=gs), (s, 0, 0, s, dx, dy)))
    out.convertConicsToQuads()
    out.simplify(fix_winding=True, keep_starting_points=False)
    return out


def play_box(ch, f):
    _, gs, cmap = play_font(f)
    pen = BoundsPen(gs)
    gs[cmap[ord(ch)]].draw(pen)
    return pen.bounds


def play_adv(ch, f):
    _, gs, cmap = play_font(f)
    return gs[cmap[ord(ch)]].width


# ---- the glyph table ----
GLYPHS = []


def sym(cp, adv=None):
    """A sign in font units; adv None: the function returns (G, advance)"""

    def deco(fn):
        GLYPHS.append((cp, adv, UNITS, fn))
        return fn

    return deco


def pic(cp, adv=1000):
    """A picture on the 24 grid"""

    def deco(fn):
        GLYPHS.append((cp, adv, GRID, fn))
        return fn

    return deco


# ---- arrows ----
def arrow(x0, x1, f, y=AXIS, L=270, H=205):
    """Rightward, from x0 to its tip at x1: a head like Play's >, a shaft like its -"""
    T, V = f['T'], f['V']
    D = V * L / H
    head = poly([(x1, y), (x1 - L, y - H), (x1 - L, y - H + V), (x1 - D, y), (x1 - L, y + H - V), (x1 - L, y + H)])
    return [head, rect(x0, y - T / 2, x1 - D + 22, y + T / 2)]


def double_arrow(x0, x1, f, y=AXIS, L=290, H=280):
    T, V = f['T'], f['V']
    D = V * L / H
    g = T / 2 + 56
    head = poly([(x1, y), (x1 - L, y - H), (x1 - L, y - H + V), (x1 - D, y), (x1 - L, y + H - V), (x1 - L, y + H)])
    end = x1 - D - (g - T / 2) * L / H
    return [head, rect(x0, y + g - T / 2, end, y + g + T / 2), rect(x0, y - g - T / 2, end, y - g + T / 2)]


@sym(0x2192, 820)
def arrow_right(f):
    return G(*arrow(60, 760, f))


@sym(0x2190, 820)
def arrow_left(f):
    use(rotate=180, about=(410, AXIS))
    return G(*arrow(60, 760, f))


@sym(0x2191, 580)
def arrow_up(f):
    use(rotate=90, about=(290, AXIS))
    return G(*arrow(-65, 645, f))


@sym(0x2193, 580)
def arrow_down(f):
    use(rotate=-90, about=(290, AXIS))
    return G(*arrow(-65, 645, f))


@sym(0x2194, 960)
def arrow_both(f):
    g = G(*arrow(480, 900, f))
    use(rotate=180, about=(480, AXIS))
    return g.add(*arrow(470, 900, f))


@sym(0x2195, 580)
def arrow_updown(f):
    use(rotate=90, about=(290, AXIS))
    g = G(*arrow(290, 660, f))
    use(rotate=-90, about=(290, AXIS))
    return g.add(*arrow(280, 660, f))


@sym(0x21C4, 820)
def arrows_over(f):
    g = G(*arrow(60, 760, f, y=AXIS + 135, L=210, H=150))
    use(rotate=180, about=(410, AXIS))
    return g.add(*arrow(60, 760, f, y=AXIS + 135, L=210, H=150))


@sym(0x21D2, 860)
def double_right(f):
    return G(*double_arrow(60, 800, f))


@sym(0x21D0, 860)
def double_left(f):
    use(rotate=180, about=(430, AXIS))
    return G(*double_arrow(60, 800, f))


@sym(0x21D4, 1000)
def double_both(f):
    g = G(*double_arrow(490, 940, f))
    use(rotate=180, about=(500, AXIS))
    return g.add(*double_arrow(490, 940, f))


def harpoon(x0, x1, y, f):
    T, V, L, H = f['T'], f['V'] * 0.9, 230, 135
    top = y + T / 2
    x_in = x1 - (T + V) * L / (T + H)
    return [poly([(x1, y - T / 2), (x1 - L, top + H), (x1 - L, top + H - V), (x_in, top), (x_in, y - T / 2)]), rect(x0, y - T / 2, x_in + 2, top)]


@sym(0x21CC, 820)
def equilibrium(f):
    g = G(*harpoon(60, 760, AXIS + 110, f))
    use(rotate=180, about=(410, AXIS))
    return g.add(*harpoon(60, 760, AXIS + 110, f))


@sym(0x27F6, 1300)
def long_right(f):
    return G(*arrow(60, 1240, f))


@sym(0x27F5, 1300)
def long_left(f):
    use(rotate=180, about=(650, AXIS))
    return G(*arrow(60, 1240, f))


def circling(f, a0, a1, r=8.8):
    """An open arc on the 24 grid, ending in a head; a0 to a1 in the direction it travels"""
    w = f['w']
    th = math.radians(a1)
    sign = 1 if a1 > a0 else -1
    end = a1 - sign * 12
    e = (12 + r * math.cos(th), 12 + r * math.sin(th))
    t = (-sign * math.sin(th), sign * math.cos(th))  # the way it travels
    n = (math.cos(th), math.sin(th))
    hw, ln = 3.7 + (w - 2.1) * 0.7, 6.0 + (w - 2.1) * 0.5
    head = poly([
        (e[0] + t[0] * ln * 0.78, e[1] + t[1] * ln * 0.78),
        (e[0] + n[0] * hw - t[0] * ln * 0.22, e[1] + n[1] * hw - t[1] * ln * 0.22),
        (e[0] - n[0] * hw - t[0] * ln * 0.22, e[1] - n[1] * hw - t[1] * ln * 0.22),
    ])
    return [stroked(arc(12, 12, r, a0, end), w), head]


@pic(0x21BB)
def clockwise(f):
    return G(*circling(f, 48, -252))


@pic(0x21BA)
def anticlockwise(f):
    return G(*circling(f, 132, 432))


# ---- triangles, squares, circles ----
@sym(0x25B6, 700)
def tri_right(f):
    return G(poly([(90, 25), (90, 605), (610, AXIS)]))


@sym(0x25C0, 700)
def tri_left(f):
    return G(poly([(610, 25), (610, 605), (90, AXIS)]))


@sym(0x25B2, 700)
def tri_up(f):
    return G(poly([(60, 45), (350, 575), (640, 45)]))


@sym(0x25BC, 700)
def tri_down(f):
    return G(poly([(60, 585), (640, 585), (350, 55)]))


@sym(0x25B8, 560)
def tri_right_small(f):
    return G(poly([(150, 150), (150, 480), (440, AXIS)]))


@sym(0x25BE, 560)
def tri_down_small(f):
    return G(poly([(115, 450), (445, 450), (280, 160)]))


@sym(0x25BA, 780)
def pointer_right(f):
    return G(poly([(90, 110), (90, 520), (700, AXIS)]))


@sym(0x25B3, 700)
def tri_up_white(f):
    return G(stroked(poly([(95, 60), (350, 560), (605, 60)]), f['T']))


@sym(0x25A1, 700)
def square_white(f):
    return G(stroked(rect(95, 60, 605, 570), f['T']))


@sym(0x25A0, 700)
def square_black(f):
    return G(rect(60, 25, 640, 605))


@sym(0x25AA, 420)
def square_small(f):
    return G(square(210, AXIS, 220))


@sym(0x25A6, 700)
def square_crosshatch(f):
    T = f['T']
    t = T * 0.72
    g = G(stroked(rect(95, 60, 605, 570), T))
    for k in (1, 2):
        g.add(bar_v(95 + 170 * k, 60, 570, t), bar_h(60 + 170 * k, 95, 605, t))
    return g


@sym(0x25A5, 700)
def square_vertical(f):
    T = f['T']
    g = G(stroked(rect(95, 60, 605, 570), T))
    for k in (1, 2, 3):
        g.add(bar_v(95 + 127.5 * k, 60, 570, T * 0.72))
    return g


@sym(0x25CF, 700)
def circle_black(f):
    return G(circle(350, AXIS, 285))


@sym(0x25CB, 700)
def circle_white(f):
    return G(stroked(circle(350, AXIS, 255), f['T']))


@sym(0x25E6, 420)
def bullet_white(f):
    return G(stroked(circle(210, AXIS, 105), f['T'] * 0.8))


@sym(0x25C6, 700)
def diamond_black(f):
    return G(poly([(350, 625), (640, AXIS), (350, 5), (60, AXIS)]))


@sym(0x25C7, 700)
def diamond_white(f):
    return G(stroked(poly([(350, 590), (600, AXIS), (350, 40), (100, AXIS)]), f['T']))


def star_pts(cx, cy, R, r):
    return [p for i in range(5) for p in (at_angles(cx, cy, R, [90 + 72 * i])[0], at_angles(cx, cy, r, [126 + 72 * i])[0])]


@sym(0x2605, 760)
def star_black(f):
    return G(poly(star_pts(380, AXIS - 15, 350, 142)))


@sym(0x2606, 760)
def star_white(f):
    return G(stroked(poly(star_pts(380, AXIS - 15, 318, 134)), f['T']))


@pic(0x2B21)
def hexagon_white(f):
    return G(stroked(poly(at_angles(12, 12, 10.4, [90 + 60 * i for i in range(6)])), f['w']))


@pic(0x2B22)
def hexagon_black(f):
    return G(poly(at_angles(12, 12, 11.5, [90 + 60 * i for i in range(6)])))


@sym(0x275A, 290)
def heavy_bar(f):
    return G(rect(60, 25, 230, 605))


@pic(0x2726)
def star_four(f):
    k = 1.75
    return G(path((12, 23.4), [('q', (12 + k, 12 + k), (23.4, 12)), ('q', (12 + k, 12 - k), (12, 0.6)), ('q', (12 - k, 12 - k), (0.6, 12)), ('q', (12 - k, 12 + k), (12, 23.4))]))


@sym(0x2307, 420)
def wavy_line(f):
    return G(stroked(curve(lambda t: (210 + 92 * math.sin(t * 4 * math.pi), -60 + 750 * t), 64), f['T'], LineJoin.ROUND_JOIN))


def asterisk(cx, cy, r, t):
    out = []
    for a in (90, 30, 150):
        p, q = at_angles(cx, cy, r, [a, a + 180])
        out.append(line([p, q], t))
    return out


@sym(0x2042, 500)
def asterism(f):
    t, r = f['T'] * 0.66, 92 if f['weight'] == 400 else 100
    return G(*asterisk(250, 470, r, t), *asterisk(122, 200, r, t), *asterisk(378, 200, r, t))


@sym(0x2387, 840)
def alternative_key(f):
    T = f['T']
    return G(line([(60, 450), (300, 450), (530, 180), (780, 180)], T), bar_h(450, 490, 780, T))


@sym(0x2630, 700)
def three_bars(f):
    b = f['T'] * 1.3
    return G(*[bar_h(AXIS + d, 80, 620, b) for d in (-205, 0, 205)])


@sym(0x2500, 600)
def box_horizontal(f):
    return G(bar_h(AXIS, 0, 600, f['T']))


# ---- marks ----
@sym(0x2713, 740)
def check(f):
    return G(line([(70, 300), (262, 90), (670, 610)], f['T'] * 1.25))


@sym(0x2714, 760)
def check_heavy(f):
    return G(line([(70, 310), (270, 100), (690, 610)], f['T'] * 2))


def x_mark(f, k, c=350, h=250):
    return G(line([(c - h, AXIS - h), (c + h, AXIS + h)], f['T'] * k), line([(c - h, AXIS + h), (c + h, AXIS - h)], f['T'] * k))


@sym(0x2715, 700)
def multiplication_x(f):
    return x_mark(f, 1.3)


@sym(0x2717, 700)
def ballot_x(f):
    return x_mark(f, 1.5, h=235)


# ---- mathematics ----
@sym(0x2227, 600)
def logical_and(f):
    return G(stroked(path((95, 50), [(300, 575), (505, 50)], False), f['T']))


@sym(0x2228, 600)
def logical_or(f):
    return G(stroked(path((95, 580), [(300, 55), (505, 580)], False), f['T']))


@sym(0x222A, 600)
def union(f):
    return G(stroked(rpoly([(110, 610), (110, 40), (490, 40), (490, 610)], 170, False), f['T']))


@sym(0x2229, 600)
def intersection(f):
    return G(stroked(rpoly([(110, 20), (110, 590), (490, 590), (490, 20)], 170, False), f['T']))


@sym(0x2216, 600)
def set_minus(f):
    return G(line([(110, 625), (490, 5)], f['T']))


@sym(0xFF0B, 1000)
def fullwidth_plus(f):
    T = f['T'] * 1.08
    return G(bar_h(AXIS, 170, 830, T), bar_v(500, AXIS - 330, AXIS + 330, T))


def equal_box(f):
    x0, _, x1, _ = play_box('=', f)
    return x0, x1, play_adv('=', f)


@sym(0x2261)
def identical(f):
    x0, x1, adv = equal_box(f)
    return G(*[bar_h(AXIS + d, x0, x1, f['T']) for d in (-160, 0, 160)]), adv


@sym(0x223C)
def tilde_op(f):
    b = play_box('~', f)
    return G(play('~', f, dy=AXIS - (b[1] + b[3]) / 2)), play_adv('~', f)


@sym(0x2245)
def approx_equal(f):
    x0, x1, adv = equal_box(f)
    b = play_box('~', f)
    return G(play('~', f, dy=490 - (b[1] + b[3]) / 2), bar_h(285, x0, x1, f['T']), bar_h(135, x0, x1, f['T'])), adv


def double_chevrons(ch, f):
    adv = play_adv(ch, f)
    step = 230 if f['weight'] == 400 else 300
    return G(play(ch, f, dx=-55, dy=0), play(ch, f, dx=-55 + step, dy=0)), adv + step - 110


@sym(0x226A)
def much_less(f):
    return double_chevrons('<', f)


@sym(0x226B)
def much_greater(f):
    return double_chevrons('>', f)


@sym(0x221D, 640)
def proportional(f):
    b = play_box('∞', f)
    return G(play('∞', f, dx=40 - b[0], dy=AXIS - (b[1] + b[3]) / 2)).cut(rect(40 + (b[2] - b[0]) * 0.74, -200, 2000, 900))


@sym(0x2208, 600)
def element_of(f):
    T = f['T']
    return G(stroked(rpoly([(525, 590), (95, 590), (95, 40), (525, 40)], 225, False), T), bar_h(AXIS, 95, 505, T))


@sym(0x2209, 600)
def not_element_of(f):
    return element_of(f).add(line([(170, -40), (440, 670)], f['T']))


@sym(0x2205, 640)
def empty_set(f):
    T = f['T']
    return G(stroked(circle(320, AXIS, 240), T), line([(125, 55), (515, 575)], T))


@sym(0x2200, 620)
def for_all(f):
    T = f['T']
    return G(stroked(path((70, 649), [(310, 0), (550, 649)], False), T), bar_h(345, 165, 455, T))


@sym(0x2203, 580)
def there_exists(f):
    T = f['T']
    return G(stroked(path((90, 649 - T / 2), [(490, 649 - T / 2), (490, T / 2), (90, T / 2)], False), T), bar_h(AXIS + 10, 130, 490, T))


@sym(0x2207, 640)
def nabla(f):
    return G(stroked(poly([(80, 610), (560, 610), (320, 40)]), f['T']))


@sym(0x2295, 640)
def circled_plus(f):
    T = f['T']
    return G(stroked(circle(320, AXIS, 255), T), bar_h(AXIS, 65, 575, T * 0.85), bar_v(320, AXIS - 255, AXIS + 255, T * 0.85))


@sym(0x2297, 640)
def circled_times(f):
    T = f['T']
    d = 255 * math.sqrt(0.5)
    return G(stroked(circle(320, AXIS, 255), T), line([(320 - d, AXIS - d), (320 + d, AXIS + d)], T * 0.85), line([(320 - d, AXIS + d), (320 + d, AXIS - d)], T * 0.85))


@sym(0x2213)
def minus_plus(f):
    x0, x1, adv = equal_box(f)
    c, T = (x0 + x1) / 2, f['T']
    return G(bar_h(555, x0, x1, T), bar_h(230, x0, x1, T), bar_v(c, 230 - (x1 - x0) / 2, 230 + (x1 - x0) / 2, T)), adv


@sym(0x22C5)
def dot_operator(f):
    return G(play('·', f)), play_adv('·', f)


@sym(0x2218, 340)
def ring_operator(f):
    return G(stroked(circle(170, AXIS, 88), f['T'] * 0.82))


# ---- superscripts, subscripts, primes ----
def small_signs(ch, f, box):
    """Above or below the line, level with Play's own small digits"""
    y = (box[1] + box[3]) / 2
    t, h = f['T'] * 0.8, 130
    if ch == '+':
        return G(bar_h(y, 50, 50 + 2 * h, t), bar_v(50 + h, y - h, y + h, t)), 360
    if ch == '-':
        return G(bar_h(y, 50, 50 + 2 * h, t)), 360
    return G(bar_h(y + 58, 50, 50 + 2 * h, t), bar_h(y - 58, 50, 50 + 2 * h, t)), 360


def small_paren(ch, f, box):
    b = play_box(ch, f)
    s = 0.5
    y = (box[1] + box[3]) / 2
    return G(play(ch, f, dx=40 - b[0] * s, dy=y - s * (b[1] + b[3]) / 2)), (b[2] - b[0]) * s + 80


@sym(0x207A)
def sup_plus(f):
    return small_signs('+', f, play_box('⁴', f))


@sym(0x207B)
def sup_minus(f):
    return small_signs('-', f, play_box('⁴', f))


@sym(0x207C)
def sup_equal(f):
    return small_signs('=', f, play_box('⁴', f))


@sym(0x207D)
def sup_left(f):
    return small_paren('(', f, play_box('⁴', f))


@sym(0x207E)
def sup_right(f):
    return small_paren(')', f, play_box('⁴', f))


@sym(0x208A)
def sub_plus(f):
    return small_signs('+', f, play_box('₄', f))


@sym(0x208B)
def sub_minus(f):
    return small_signs('-', f, play_box('₄', f))


@sym(0x208C)
def sub_equal(f):
    return small_signs('=', f, play_box('₄', f))


@sym(0x208D)
def sub_left(f):
    return small_paren('(', f, play_box('₄', f))


@sym(0x208E)
def sub_right(f):
    return small_paren(')', f, play_box('₄', f))


def prime_at(x, f):
    k = 0 if f['weight'] == 400 else 26
    return poly([(x + 45, 670), (x + 150 + k, 670), (x + 62 + k, 430), (x, 430)])


@sym(0x2032, 240)
def prime(f):
    return G(prime_at(40, f))


@sym(0x2033, 400)
def double_prime(f):
    return G(prime_at(40, f), prime_at(200, f))


# ---- dashes and spaces, to Play's own measures ----
@sym(0x2010)
def hyphen(f):
    b = play_box('-', f)
    return G(rect(b[0], b[1], b[2], b[3])), play_adv('-', f)


@sym(0x2011)
def hyphen_no_break(f):
    return hyphen(f)


@sym(0x2012)
def figure_dash(f):
    b = play_box('-', f)
    adv = play_adv('0', f)
    return G(rect(40, b[1], adv - 40, b[3])), adv


@sym(0x2015)
def horizontal_bar(f):
    b = play_box('—', f)
    return G(rect(b[0], b[1], b[2], b[3])), play_adv('—', f)


SPACES = {0x2002: 500, 0x2003: 1000, 0x2007: 580, 0x2009: 200, 0x200A: 100, 0x202F: 200}
for _cp, _adv in SPACES.items():
    sym(_cp, _adv)(lambda f: G())


# ---- Play's own letters where the data needs one more ----
@sym(0x2103)
def degree_celsius(f):
    d = play_adv('°', f) - 20
    return G(play('°', f), play('C', f, dx=d)), d + play_adv('C', f)


@sym(0x2109)
def degree_fahrenheit(f):
    d = play_adv('°', f) - 20
    return G(play('°', f), play('F', f, dx=d)), d + play_adv('F', f)


@sym(0x212A)
def kelvin_sign(f):
    return G(play('K', f)), play_adv('K', f)


@sym(0x212B)
def angstrom_sign(f):
    return G(play('Å', f)), play_adv('Å', f)


@sym(0x02BB)
def okina(f):
    return G(play('‘', f)), play_adv('‘', f)


@sym(0x1E6C)
def t_dot_below(f):
    t, d = play_box('T', f), play_box('̣', f)
    return G(play('T', f), play('̣', f, dx=(t[0] + t[2]) / 2 - (d[0] + d[2]) / 2)), play_adv('T', f)


@sym(0x1E28)
def h_cedilla(f):
    h, c = play_box('H', f), play_box('¸', f)
    return G(play('H', f), play('¸', f, dx=(h[0] + h[2]) / 2 - (c[0] + c[2]) / 2)), play_adv('H', f)


# ---- pictures: files ----
@pic(0x1F4C1)
def folder(f):
    return G(stroked(rpoly([(1.8, 3.6), (1.8, 20.4), (9.2, 20.4), (11.8, 16.8), (22.2, 16.8), (22.2, 3.6)], 1.1), f['w']))


@pic(0x1F4C2)
def folder_open(f):
    w = f['w']
    return G(
        stroked(rpoly([(2.6, 4.4), (2.6, 20.4), (9.4, 20.4), (12, 16.8), (20.2, 16.8), (20.2, 12.4)], 1.0, False), w),
        stroked(rpoly([(1.0, 3.6), (5.0, 12.6), (23.2, 12.6), (19.4, 3.6)], 0.8), w),
    )


def page_outline(x0, y0, x1, y1, fold, w):
    return [
        stroked(poly([(x0, y0), (x0, y1), (x1 - fold, y1), (x1, y1 - fold), (x1, y0)]), w),
        line([(x1 - fold, y1), (x1 - fold, y1 - fold), (x1, y1 - fold)], w * 0.85),
    ]


@pic(0x1F4C4)
def page(f):
    w = f['w']
    ys = (13.0, 9.2, 5.4) if w < 3 else (11.6, 6.4)
    return G(*page_outline(4.2, 1.2, 19.8, 22.8, 5.2, w), *[bar_h(y, 7.8, 16.2, w * 0.8) for y in ys])


@pic(0x1F4D1)
def bookmark_tabs(f):
    w = f['w']
    ys = (16.4, 12, 7.6) if w < 3 else (14.2, 8.2)
    return G(
        stroked(rect(2.6, 1.3, 17.2, 22.7), w),
        rect(17.2, 17.6, 22.2, 21.4),
        rect(17.2, 10.6, 22.2, 14.4),
        rect(17.2, 3.6, 22.2, 7.4),
        *[bar_h(y, 6.2, 13.6, w * 0.8) for y in ys],
    )


@pic(0x1F5C2)
def card_dividers(f):
    w = f['w']
    g = G(stroked(rpoly([(2, 2.2), (2, 14.6), (7.2, 14.6), (8.4, 17.4), (14.4, 17.4), (15.6, 14.6), (22, 14.6), (22, 2.2)], 0.6), w))
    if w < 3:
        return g.add(bar_h(19.6, 3.6, 20.4, w * 0.8), bar_h(22.8, 6.0, 18.0, w * 0.8))
    return g.add(bar_h(20.6, 3.6, 20.4, w * 0.8))


@pic(0x1F4BE)
def floppy(f):
    w = f['w']
    g = G(stroked(poly([(2, 2), (2, 22), (18.2, 22), (22, 18.2), (22, 2)]), w))
    g.add(rect(7.2, 15.4, 16.4, 22))
    g.cut(rect(12.2, 17.2, 14.6, 20.6))
    return g.add(stroked(rect(6, 2, 18, 10.8), w * 0.9))


@pic(0x1F4E5)
def inbox(f):
    w = f['w']
    head = 5.8 + (w - 2.1) * 0.5
    return G(
        stroked(rpoly([(2.2, 11.8), (2.2, 2.4), (21.8, 2.4), (21.8, 11.8)], 1.0, False), w),
        bar_v(12, 12, 23, w * 1.15),
        poly([(12 - head, 12.8), (12, 5.8), (12 + head, 12.8)]),
    )


@pic(0x1F5BC)
def picture(f):
    w = f['w']
    g = G(stroked(rect(1.8, 3, 22.2, 21), w))
    g.add(poly([(5, 6.2), (9.8, 13.6), (12.8, 9.8), (14.8, 12.2), (18.9, 6.2)]))
    return g.add(circle(15.8, 16.6, 1.9 + (w - 2.1) * 0.3))


@pic(0x1F4CA)
def bar_chart(f):
    w = f['w']
    return G(rect(3.6, 3, 8.4, 11.6), rect(9.6, 3, 14.4, 21), rect(15.6, 3, 20.4, 15.4), bar_h(2, 1, 23, w))


@pic(0x1F4C8)
def chart_up(f):
    w = f['w']
    g = G(stroked(path((2.6, 22.8), [(2.6, 2.6), (22.8, 2.6)], False), w))
    return g.add(stroked(path((6, 7.2), [(10.6, 12.2), (14.2, 9.2), (21.4, 18.6)], False), w), poly([(22.8, 20.8), (16.8, 19.4), (21.4, 15.0)]))


@pic(0x1F4C5)
def calendar(f):
    w = f['w']
    g = G(stroked(rect(2.4, 2.2, 21.6, 20), w))
    g.add(rect(2.4, 14.4, 21.6, 20))
    g.cut(rect(5.8, 17.2, 10, 20.8), rect(14, 17.2, 18.2, 20.8))
    g.add(bar_v(7.9, 16.6, 23.4, 2.1 + (w - 2.1) * 0.5), bar_v(16.1, 16.6, 23.4, 2.1 + (w - 2.1) * 0.5))
    s = 2.5 if w < 3 else 3.1
    for x in (7, 12, 17):
        g.add(square(x, 10.6 if w < 3 else 9.4, s))
    if w < 3:
        for x in (7, 12):
            g.add(square(x, 6.2, s))
    return g


# ---- pictures: objects ----
@pic(0x1F512)
def lock(f):
    w = f['w']
    k = 1.15 + (w - 2.1) * 0.15
    g = G(rrect(3.2, 1.0, 20.8, 13.4, 1.5), stroked(rpoly([(7.2, 12.5), (7.2, 22.6), (16.8, 22.6), (16.8, 12.5)], 4.6, False), w))
    return g.cut(rect(12 - k, 4.0, 12 + k, 9.8))


def gear_teeth(n, R, r, half_out, half_in):
    pts = []
    for t in range(n):
        c = t * 360 / n
        pts += at_angles(12, 12, r, [c - half_in]) + at_angles(12, 12, R, [c - half_out, c + half_out]) + at_angles(12, 12, r, [c + half_in])
    return pts


@pic(0x2699)
def gear(f):
    return G(poly(gear_teeth(8, 12.0, 9.3, 9.5, 15.5))).cut(circle(12, 12, 4.4 if f['w'] < 3 else 3.7))


@pic(0x1F50D)
def magnifier(f):
    w = f['w']
    return G(stroked(circle(9.9, 14.1, 7.6), w), line([(15.2, 8.8), (22.6, 1.4)], w * 1.5))


@pic(0x2693)
def anchor(f):
    w = f['w']
    b = 2.7 + (w - 2.1) * 0.5
    return G(
        stroked(circle(12, 20.6, 2.5), w * 0.9),
        bar_v(12, 1.0, 18.2, w),
        bar_h(14.4, 6.8, 17.2, w),
        stroked(path((3.1, 8.6), [('q', (3.6, 1.6), (12, 1.6)), ('q', (20.4, 1.6), (20.9, 8.6))], False), w),
        poly([(3.1 - b, 7.6), (3.1, 12.4), (3.1 + b, 7.6)]),
        poly([(20.9 - b, 7.6), (20.9, 12.4), (20.9 + b, 7.6)]),
    )


@pic(0x1F9EA)
def test_tube(f):
    w = f['w']
    x0, x1 = 8.2, 15.8
    g = G(bar_h(22.2, 6.2, 17.8, w), stroked(rpoly([(x0, 22), (x0, 1.4), (x1, 1.4), (x1, 22)], 3.6, False), w))
    return g.add(rpoly([(x0, 11), (x0, 1.4), (x1, 1.4), (x1, 11)], [0, 3.6, 3.6, 0]))


@pic(0x1F9CA)
def ice_cube(f):
    w = f['w']
    v = at_angles(12, 12, 10.6, [90 + 60 * i for i in range(6)])
    return G(stroked(poly(v), w), line([v[1], (12, 12), v[5]], w * 0.9), bar_v(12, v[3][1], 12, w * 0.9))


@pic(0x1F6E4)
def railway(f):
    w = f['w']
    def half(y):
        return 8 - (y - 0.8) * 5.6 / 22.4
    g = G(line([(4, 0.8), (9.6, 23.2)], w), line([(20, 0.8), (14.4, 23.2)], w))
    for y in ((3.6, 9.2, 14.4, 19.2) if w < 3 else (4.2, 11.4, 18.2)):
        g.add(bar_h(y, 12 - half(y) - 1.9, 12 + half(y) + 1.9, w * 0.9))
    return g


@pic(0x1F4E6)
def package(f):
    w = f['w']
    return G(stroked(rect(3.2, 1.6, 20.8, 14.6), w), stroked(rect(1.6, 14.6, 22.4, 21.4), w), rect(10, 8.8, 14, 21.4))


@pic(0x2697)
def alembic(f):
    # a conical flask, part full: a retort's outline reads as a bomb at these sizes
    w = f['w']
    x_at = lambda y: 2.2 + (y - 1.8) * 7.2 / 12.8
    return G(
        stroked(rpoly([(9.4, 22), (9.4, 14.6), (2.2, 1.8), (21.8, 1.8), (14.6, 14.6), (14.6, 22)], [0, 0, 1.4, 1.4, 0, 0], False), w),
        bar_h(22.2, 7.2, 16.8, w),
        poly([(x_at(8.4), 8.4), (2.2, 1.8), (21.8, 1.8), (24 - x_at(8.4), 8.4)]),
    )


@pic(0x26A0)
def warning(f):
    w = f['w']
    k = 1.1 + (w - 2.1) * 0.25
    return G(stroked(rpoly([(1.8, 2.4), (12, 22), (22.2, 2.4)], 1.0), w), rect(12 - k, 9.2, 12 + k, 15.6), square(12, 6.3, 2 * k))


@pic(0x2B06)
def up_black(f):
    return G(poly([(12, 23), (2.2, 12.4), (8, 12.4), (8, 1), (16, 1), (16, 12.4), (21.8, 12.4)]))


@pic(0x2708)
def airplane(f):
    use(rotate=-45)
    half = [(12, 23.6), (13.3, 22.2), (13.8, 15.4), (23, 9.3), (23, 6.8), (13.8, 10.0), (13.3, 4.4), (16.4, 2.0), (16.4, 0.5), (12, 1.5)]
    return G(poly(half + mirrored(half[1:-1])))


@pic(0x274C)
def cross_mark(f):
    t = f['w'] * 1.9
    return G(line([(4, 4), (20, 20)], t), line([(4, 20), (20, 4)], t))


@pic(0x1F4E1)
def antenna(f):
    w = f['w']
    use(rotate=-45)
    g = G(path((3.2, 12.6), arc_segs(12, 12.6, 8.8, 180, 360), True))
    g.add(bar_v(12, 12, 18.6, w * 0.85), square(12, 19.4, 2.8 + (w - 2.1) * 0.4))
    use()
    g.add(poly([(5.4, 0.8), (16.6, 0.8), (11, 10.2)]))
    if w < 3:
        g.add(stroked(arc(17.4, 17.4, 5.4, -22, 112), w * 0.85))
    return g


@pic(0x1F5D1)
def wastebasket(f):
    w = f['w']
    g = G(
        bar_h(19.4, 2.4, 21.6, w),
        stroked(path((8.6, 19.4), [(8.6, 22.8), (15.4, 22.8), (15.4, 19.4)], False), w * 0.9),
        stroked(path((4.8, 19.4), [(6.4, 1.4), (17.6, 1.4), (19.2, 19.4)], False), w),
    )
    if w < 3:
        g.add(bar_v(9.8, 5.0, 16, w * 0.8), bar_v(14.2, 5.0, 16, w * 0.8))
    return g


@pic(0x1F380)
def ribbon(f):
    w = f['w']

    def loop(k, flip):
        """A loop of the bow; k = 1 its outline, smaller for the hole in it"""
        x = (lambda v: 24 - v) if flip else (lambda v: v)
        s = 1 - k
        knot = (x(12 - 1.4 * k), 13.5)
        top, low = (x(1.2 + s * 2.2), 19.6 - s * 2.4), (x(1.2 + s * 2.2), 7.4 + s * 2.4)
        return path(knot, [('q', (x(6.4), 20.8 - s * 2.8), top), ('q', (x(0.2 + s * 4.6), 13.5), low), ('q', (x(6.4), 6.2 + s * 2.8), knot)])

    g = G()
    for flip in (False, True):
        side = G(loop(1, flip))
        if w < 3:
            side.cut(loop(0.56, flip))
        g.add(side.p)
    tail = [(10.6, 11), (5.8, 1.0), (8.6, 2.6), (10.8, 0.6), (13.2, 10.6)]
    return g.add(rect(9.8, 10.4, 14.2, 16.6), poly(tail), poly(mirrored(tail)))


@pic(0x1F5FA)
def world_map(f):
    w = f['w']
    x = [1.8, 8.4, 15.6, 22.2]
    return G(
        stroked(poly([(x[0], 3.8), (x[0], 20.2), (x[1], 22.6), (x[2], 20.2), (x[3], 22.6), (x[3], 6.2), (x[2], 3.8), (x[1], 6.2)]), w),
        line([(x[1], 6.2), (x[1], 22.6)], w * 0.85),
        line([(x[2], 3.8), (x[2], 20.2)], w * 0.85),
    )


@pic(0x1F527)
def wrench(f):
    w = f['w']
    t = 2.0 + (w - 2.1) * 0.5
    use(rotate=-45)
    return G(rect(12 - t, 0.2, 12 + t, 15), circle(12, 18.1, 5.9)).cut(rect(10, 18.1, 14, 25))


@pic(0x1F6F0)
def satellite(f):
    w = f['w']
    use(rotate=-40)
    g = G(rrect(9.4, 9.2, 14.6, 14.8, 0.8))
    for x0, x1 in ((0.8, 7.4), (16.6, 23.2)):
        g.add(rect(x0, 8.6, x1, 15.4))
        if w < 3:
            g.cut(bar_v((x0 + x1) / 2, 7, 17, 0.9))
    g.add(bar_h(12, 7.2, 9.6, w), bar_h(12, 14.4, 16.8, w), bar_v(12, 14.6, 18.2, w * 0.85))
    g.add(path((8.4, 21.6), arc_segs(12, 21.6, 3.6, 180, 360), True))
    return g


@pic(0x1F6A2)
def ship(f):
    w = f['w']
    g = G(poly([(0.6, 9.4), (23.4, 9.4), (20.2, 1.6), (3.8, 1.6)]), rect(5.8, 9.0, 18.2, 14.0), rect(9.8, 13.6, 14.4, 21.8))
    if w < 3:
        for x in (8.0, 12.0, 16.0):
            g.cut(rect(x - 0.9, 10.8, x + 0.9, 12.6))
        g.cut(rect(9.8, 17.4, 14.4, 18.8))
    return g


@pic(0x23F8)
def pause(f):
    return G(rect(5.8, 2.2, 10.2, 21.8), rect(13.8, 2.2, 18.2, 21.8))


@pic(0x23F3)
def hourglass(f):
    w = f['w']
    side = [(6.2, 22.4), (6.2, 17.8), (10.8, 12), (6.2, 6.2), (6.2, 1.6)]
    g = G(bar_h(22.6, 3.8, 20.2, w), bar_h(1.4, 3.8, 20.2, w))
    g.add(stroked(path(side[0], side[1:], False), w), stroked(path(mirrored(side)[0], mirrored(side)[1:], False), w))
    return g.add(poly([(8.2, 17.6), (15.8, 17.6), (12, 13)]), poly([(7.6, 2.4), (16.4, 2.4), (12, 7.6)]))


@pic(0x23F1)
def stopwatch(f):
    w = f['w']
    return G(
        stroked(circle(12, 10.2, 8.8), w),
        rect(9.4, 21.3, 14.6, 23.6),
        bar_v(12, 18.6, 21.6, w),
        line([(18.4, 16.6), (20.6, 18.8)], w),
        bar_v(12, 10.2, 15.8, w),
        square(12, 10.2, w * 1.5),
    )


@pic(0x1F441)
def eye(f):
    w = f['w']
    g = G(stroked(path((1.0, 12), [('q', (12, 23.8), (23.0, 12)), ('q', (12, 0.2), (1.0, 12))]), w), circle(12, 12, 3.9 + (w - 2.1) * 0.3))
    return g


BUBBLE = [(1.8, 6.4), (1.8, 22), (22.2, 22), (22.2, 6.4), (11.6, 6.4), (5.4, 1.0), (6.2, 6.4)]


@pic(0x1F5E8)
def speech_bubble(f):
    return G(stroked(rpoly(BUBBLE, [1.2, 1.2, 1.2, 1.2, 0, 0, 0]), f['w']))


def eye_slashed(f):
    """A hidden layer. The Outliner and the spin-off panel write it 👁 ZWJ 🗨; it is drawn as the eye struck through."""
    use(GRID)
    w = f['w']
    ends = [(3.4, 22.2), (20.6, 1.8)]
    return eye(f).cut(line(ends, w + 1.9)).add(line(ends, w))


# ---- pictures: nature ----
@pic(0x1F310)
def globe_meridians(f):
    w = f['w']
    g = G(stroked(circle(12, 12, 10.6), w), stroked(circle(12, 12, 4.7, 10.6), w * 0.8), bar_h(12, 1.4, 22.6, w * 0.8))
    if w < 3:
        h = math.sqrt(10.6**2 - 5.7**2)
        g.add(bar_h(17.7, 12 - h, 12 + h, w * 0.8), bar_h(6.3, 12 - h, 12 + h, w * 0.8))
    return g


@pic(0x1F30D)
def earth(f):
    w = f['w']
    land = G(
        poly([(9.4, 20.8), (13.8, 21.2), (17.6, 19.2), (15.6, 17.2), (12.8, 17.9), (12, 16.3), (9.6, 16.5), (8.2, 18.4)]),
        poly([(7.4, 14.6), (11.2, 15.3), (13.6, 14.7), (16.1, 14.3), (17.8, 11.7), (16.3, 9.2), (15.3, 4.6), (13.2, 2.4), (12.1, 2.8), (11.7, 6.4), (10.5, 9.4), (8, 10.2), (6.2, 12.4)]),
    )
    return G(stroked(circle(12, 12, 10.6), w)).add(land.keep(circle(12, 12, 10.6)).p)


@pic(0x1F30A)
def water(f):
    w = f['w']
    ys = (4.8, 12, 19.2) if w < 3 else (6.2, 17.8)
    return G(*[stroked(curve(lambda t, y=y: (0.8 + 22.4 * t, y + 2.3 * math.sin(t * 5 * math.pi + 0.3)), 64), w, LineJoin.ROUND_JOIN) for y in ys])


@pic(0x1F300)
def cyclone(f):
    w = f['w']
    turns = 2.35 if w < 3 else 1.75
    return G(stroked(curve(lambda t: (12 + (0.6 + 10.4 * t) * math.cos(t * turns * 2 * math.pi + 1.1), 12 + (0.6 + 10.4 * t) * math.sin(t * turns * 2 * math.pi + 1.1)), 96), w, LineJoin.ROUND_JOIN))


@pic(0x1F30C)
def milky_way(f):
    g = G(rrect(1.4, 1.4, 22.6, 22.6, 2.2))
    use(rotate=38)
    g.cut(circle(12, 12, 10.4, 2.7))
    use()
    return g.cut(square(6, 18.6, 2.4), square(18.2, 5.4, 2.4), square(17.6, 18.8, 1.8), square(5.6, 6.0, 1.8))


@pic(0x1F9A0)
def microbe(f):
    w = f['w']
    g = G(circle(12, 12, 7.6))
    for a in range(0, 360, 45):
        (x0, y0), (x1, y1) = at_angles(12, 12, 6.5, [a + 12])[0], at_angles(12, 12, 10.6, [a + 12])[0]
        g.add(line([(x0, y0), (x1, y1)], w * 0.95), square(x1, y1, 2.5 + (w - 2.1) * 0.4))
    r = 1.45 if w < 3 else 1.75
    return g.cut(circle(9.4, 14, r), circle(14.6, 13.2, r * 0.8), circle(11.8, 8.6, r * 0.9))


@pic(0x267B)
def recycling(f):
    t = 1.65 + (f['w'] - 2.1) * 0.45
    arrow_pts = [(18.4, 3.6 - t), (9.6, 3.6 - t), (9.6, 3.6 - 2.5 * t), (5.0, 3.6), (9.6, 3.6 + 2.5 * t), (9.6, 3.6 + t), (18.4, 3.6 + t)]
    g = G()
    for a in (0, 120, 240):
        use(rotate=a, about=(12, 10.4))
        g.add(poly(arrow_pts))
    return g


@pic(0x1F504)
def anticlockwise_arrows(f):
    return G(*circling(f, 18, 150), *circling(f, 198, 330))


@pic(0x26F0)
def mountain(f):
    w = f['w']
    g = G(poly([(0.6, 2.2), (9, 18.4), (11.8, 13.6), (15, 20.4), (23.4, 2.2)]))
    return g.cut(line([(11.4, 13.4), (13.4, 15.2), (15, 13.7), (16.6, 15.2), (18.8, 13.2)], w * 0.8))


@pic(0x1F334)
def palm(f):
    w = f['w']
    grow = (w - 2.1) * 0.35
    g = G(path((8.6, 1.3), [(13.2, 1.3), ('q', (12.2, 7.8), (14.0, 15.6)), (12.4, 15.6), ('q', (9.6, 8.2), (8.6, 1.3))]), path((3.0, 0.2), [('q', (11.2, 4.0), (19.6, 0.2))]))
    c = (13.3, 15.8)
    for tip, up, low in (
        ((0.4, 9.6), (4.4, 21.4), (7.6, 15.0)),
        ((3.0, 20.2), (6.9, 23.4), (8.2, 17.4)),
        ((16.0, 23.6), (11.4, 23.4), (14.4, 18.8)),
        ((23.4, 17.9), (19.8, 22.9), (18.0, 17.4)),
        ((22.8, 8.0), (23.2, 19.4), (17.8, 14.2)),
    ):
        g.add(path(c, [('q', (up[0] - grow * 0.4, up[1] + grow), tip), ('q', (low[0], low[1] - grow), c)]))
    return g


@pic(0x1F985)
def eagle(f):
    right = [
        (12, 16.4), (14.6, 16.6), (19.2, 18.7), (23.7, 19.0),
        (23.4, 15.9), (21.5, 16.4), (22.5, 13.1), (20.3, 14.1), (21.0, 10.8), (18.6, 12.3), (18.7, 8.9), (15.7, 11.1),
        (14.7, 8.6), (16.5, 3.6), (14.1, 4.9), (13.7, 1.3), (12, 3.2),
    ]
    g = G(poly(right + mirrored(right)))
    g.add(poly([(10.7, 15.8), (10.6, 19.2), (11.8, 20.6), (13.6, 20.5), (16.5, 18.7), (15.9, 17.1), (14.3, 18.0), (13.6, 15.8)]))
    if f['w'] < 3:
        g.cut(circle(13.0, 19.1, 0.62))
    return g


@pic(0x1F426)
def bird(f):
    w = f['w']
    g = G(path((20, 16.4), [('q', (19.6, 21.2), (15, 21)), ('q', (11.2, 20.6), (10.2, 16.6)), ('q', (7, 13.6), (0.8, 13.4)), ('q', (6.6, 4.4), (13.8, 5.2)), ('q', (20, 6.8), (20, 16.4))]))
    g.add(poly([(19.2, 19.0), (23.4, 17.2), (19.4, 15.2)]))
    g.add(bar_v(11.6, 1.2, 6, w * 0.8), bar_v(15, 1.2, 6, w * 0.8))
    if w < 3:
        g.cut(circle(16.2, 17.6, 0.95))
        g.cut(stroked(path((16.8, 13.2), [('q', (12.6, 8.0), (8.2, 11.6))], False), 1.1))
    return g


@pic(0x1F9EC)
def dna(f):
    w = f['w']
    # a helix up the diagonal, three half-turns, its strands crossing at each end of them
    use(rotate=-45)
    A, y0, length = 6.6, -3.4, 30.8
    def side(t):
        return A * math.sin(t * 3 * math.pi)
    def strand(s):
        return curve(lambda t: (12 + s * side(t), y0 + length * t), 72)
    g = G()
    for lobe in (1 / 6, 1 / 2, 5 / 6):
        for d in (-0.07, 0.07) if w < 3 else (0,):
            dx = abs(side(lobe + d))
            g.add(bar_h(y0 + length * (lobe + d), 12 - dx, 12 + dx, w * 0.8))
    g.add(stroked(strand(-1), w, LineJoin.ROUND_JOIN))
    g.cut(stroked(strand(1), w + 1.7, LineJoin.ROUND_JOIN))
    return g.add(stroked(strand(1), w, LineJoin.ROUND_JOIN))


# ---- flags: colour layers, 20 x 14 on the grid ----
PALETTE = {
    'green': (0, 0.57, 0.27), 'white': (0.97, 0.97, 0.97), 'red': (0.81, 0.17, 0.22), 'turk': (0.89, 0.04, 0.09),
    'copper': (0.84, 0.47, 0), 'olive': (0.31, 0.36, 0.19), 'grey': (0.63, 0.64, 0.66),
}
PALETTE_NAMES = list(PALETTE)
FLAG = (2, 5, 22, 19)


def flag_italy():
    return [('green', rect(2, 5, 8.67, 19)), ('white', rect(8.67, 5, 15.33, 19)), ('red', rect(15.33, 5, 22, 19))]


def flag_malta():
    return [('white', rect(2, 5, 12, 19)), ('red', rect(12, 5, 22, 19)), ('grey', G(bar_v(5, 13.2, 17.8, 1.2), bar_h(15.5, 2.7, 7.3, 1.2)).p)]


def flag_cyprus():
    island = poly([(6.6, 12.2), (9, 13.2), (12.4, 13.8), (14, 15.2), (18, 16.8), (15.2, 14.1), (14.4, 12.2), (12.2, 11.0), (9.4, 11.0)])
    leaves = G(stroked(path((7.6, 9.8), [('q', (9, 7.4), (11.4, 7.2))], False), 0.9), stroked(path((16.4, 9.8), [('q', (15, 7.4), (12.6, 7.2))], False), 0.9)).p
    return [('white', rect(*FLAG)), ('copper', island), ('olive', leaves)]


def flag_turkey():
    crescent = G(circle(9.6, 12, 4.4)).cut(circle(10.8, 12, 3.5))
    return [('turk', rect(*FLAG)), ('white', crescent.add(poly(star_pts(14.7, 12, 2.2, 0.85))).p)]


FLAGS = {('I', 'T'): ('it', flag_italy), ('M', 'T'): ('mt', flag_malta), ('C', 'Y'): ('cy', flag_cyprus), ('T', 'R'): ('tr', flag_turkey)}


def outlined(p):
    q = Path(p)
    q.simplify(fix_winding=True, keep_starting_points=False, clockwise=True)
    q.convertConicsToQuads()
    pen = TTGlyphPen(None)
    q.draw(RoundingPen(pen))
    return pen.glyph()


def build(face, f, out):
    glyphs, adv = {}, {}

    def put(name, p, a):
        glyphs[name] = outlined(p)
        adv[name] = a

    use(UNITS)
    put('.notdef', rect(60, 0, 440, 649), 500)
    put('space', Path(), 250)
    cmap = {0x20: 'space'}
    for cp, a, space, draw in GLYPHS:
        use(space)
        drawn = draw(f)
        name = f'u{cp:05X}'
        if isinstance(drawn, tuple):
            drawn, a = drawn
        put(name, drawn.p, a)
        cmap[cp] = name
    use(GRID)

    # 👁 ZWJ 🗨, one drawing
    put('eye_slashed', eye_slashed(f).p, 1000)
    put('zwj', Path(), 0)
    cmap[0x200D] = 'zwj'
    features = ['languagesystem DFLT dflt;', 'feature ccmp {', f'  sub u{0x1F441:05X} zwj u{0x1F5E8:05X} by eye_slashed;']

    # flags: a pair of regional indicators, one colour-layered glyph
    colour = {}
    use(GRID)
    letters = sorted({c for pair in FLAGS for c in pair})
    for c in letters:
        put(f'ri_{c}', rrect(4, 2, 20, 22, 2), 1000)
        cmap[0x1F1E6 + ord(c) - 65] = f'ri_{c}'
    for pair, (code, layers) in FLAGS.items():
        name = f'flag_{code}'
        put(name, rect(*FLAG), 1000)
        colour[name] = []
        for i, (ink, p) in enumerate(layers()):
            put(f'{name}_{i}', p, 1000)
            colour[name].append((f'{name}_{i}', PALETTE_NAMES.index(ink)))
        features.append(f'  sub ri_{pair[0]} ri_{pair[1]} by {name};')
    features.append('} ccmp;')

    fb = FontBuilder(1000, isTTF=True)
    fb.setupGlyphOrder(list(glyphs))
    fb.setupCharacterMap(cmap)
    fb.setupGlyf(glyphs)
    glyf = fb.font['glyf']
    fb.setupHorizontalMetrics({n: (adv[n], glyf[n].xMin if glyf[n].numberOfContours else 0) for n in glyphs})
    fb.setupHorizontalHeader(ascent=937, descent=-220, lineGap=0)
    fam = 'PRISM Symbols'
    fb.setupNameTable({
        'copyright': COPYRIGHT, 'familyName': fam, 'styleName': face, 'uniqueFontIdentifier': f'{VERSION};CIESM;PRISMSymbols-{face}',
        'fullName': f'{fam} {face}', 'psName': f'PRISMSymbols-{face}', 'version': VERSION, 'designer': 'Kaveh Rassoulzadegan',
        'licenseDescription': LICENCE, 'licenseInfoURL': LICENCE_URL,
    })
    fb.setupOS2(sTypoAscender=937, sTypoDescender=-220, sTypoLineGap=0, usWinAscent=1052, usWinDescent=224, usWeightClass=f['weight'], sxHeight=484, sCapHeight=649, fsType=0)
    fb.setupPost()
    fb.setupCOLR(colour, version=0)
    fb.setupCPAL([[(*PALETTE[n], 1.0) for n in PALETTE_NAMES]])
    fb.addOpenTypeFeatures('\n'.join(features))
    fb.save(out)
    return sorted(c for c in cmap if c != 0x20), len(glyphs)


def unicode_range(cps):
    runs, start, prev = [], cps[0], cps[0]
    for c in cps[1:]:
        if c != prev + 1:
            runs.append((start, prev))
            start = c
        prev = c
    runs.append((start, prev))
    return ', '.join(f'U+{a:X}' if a == b else f'U+{a:X}-{b:X}' for a, b in runs)


def main():
    for face, f in FACES.items():
        out = os.path.join(ROOT, 'fonts', f'PRISM-Symbols-{face}.ttf')
        cps, n = build(face, f, out)
        print(f'{face}: {len(cps)} characters, {n} glyphs, {os.path.getsize(out) / 1024:.1f} KB')
    ranges = unicode_range(cps)
    for css in ('src/ui/styles/main.css', 'programs/bathymetric-flight/flight.css'):
        p = os.path.join(ROOT, css)
        with open(p, encoding='utf-8', newline='') as file:
            text = file.read()
        new, n = re.subn(r'unicode-range:[^;]*;', f'unicode-range: {ranges};', text)
        if n and new != text:
            with open(p, 'w', encoding='utf-8', newline='') as file:
                file.write(new)
        print(css, 'unicode-range:', 'updated' if n and new != text else ('unchanged' if n else 'no rule yet'))
    print(ranges)


if __name__ == '__main__':
    main()
