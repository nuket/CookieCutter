#!/usr/bin/env python3
"""
Generate the Chrome Web Store promo tiles for CookieCutter.

Outputs into dist/:
    promo-small-440x280.png / .svg              small promo tile
    promo-marquee-1400x560.png / .svg           marquee promo tile
    promo-marquee-1400x560-<browser>.png / .svg the marquee again, once for
                                                each panel-<browser>.png
    promo-readme-1400x560.png / .svg            the picture at the top of the
                                                README, naming all three browsers
    badge-chrome.svg, badge-firefox.svg         the README's links to the stores

The PNGs are rendered with Pillow and are what you upload. The SVGs are
written from the same coordinates with live text and embedded images, so
they can be reworked in Inkscape. Fonts: Segoe UI on Windows, Noto Sans
elsewhere (Bold + Regular).

Assets (in this folder):
    cookie.png            bitten-cookie artwork, RGBA cutout
    panel.png             side panel screenshot, 420x716, sample data
                          (make-screenshots.py redraws it)
    panel-<browser>.png   the panel at work in a real browser
                          (capture-panels.py takes them)
    logo-*.svg            the two stores' logos for the badges, one path
                          each on a 24x24 grid (from Simple Icons)
"""

import base64
import glob
import os
import re
import sys
from xml.sax.saxutils import escape
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
DIST = os.path.join(ROOT, 'dist')

# The first pair of fonts found on this machine: (family, bold, regular).
FONTS = [
    ('Segoe UI',  r'C:\Windows\Fonts\segoeuib.ttf', r'C:\Windows\Fonts\segoeui.ttf'),
    ('Noto Sans', '/usr/share/fonts/truetype/noto/NotoSans-Bold.ttf', '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf'),
]
FAMILY, BOLD, REG = next((f for f in FONTS if os.path.isfile(f[1]) and os.path.isfile(f[2])), (None, None, None))
if not FAMILY:
    sys.exit('no font found: needs Segoe UI (Windows) or Noto Sans (' + os.path.dirname(FONTS[1][1]) + ')')
# The SVGs name the font the PNGs were measured in first, then stand-ins.
SVG_FONT = ', '.join(f"'{name}'" for name in [FAMILY] + [f[0] for f in FONTS if f[0] != FAMILY]) + ', Roboto, Helvetica, Arial, sans-serif'

# Palette: warm near-black to dark cocoa, off-white type, cookie-gold accent.
BG0    = (19, 13, 8)
BG1    = (43, 26, 11)
TITLE  = (246, 240, 230)
ACCENT = (222, 170, 96)
MUTED  = (181, 168, 144)
GREEN  = (63, 196, 106)
GLOW   = (255, 140, 26)

# The line above the name on the marquee. Edge's store and the README get
# one of their own.
EYEBROW        = 'BROWSER EXTENSION FOR CHROME & FIREFOX'
EYEBROW_EDGE   = 'BROWSER EXTENSION FOR MICROSOFT EDGE'
EYEBROW_README = 'BROWSER EXTENSION FOR CHROME, FIREFOX, AND EDGE'

# The README's two store badges: file name, the store's logo, the store,
# what clicking does.
BADGES = [
    ('badge-chrome',  'logo-chrome-web-store.svg', 'Chrome Web Store', 'Install'),
    ('badge-firefox', 'logo-firefox.svg',          'Firefox Add-ons',  'Install'),
]
BADGE_LABEL  = BG1               # behind the store's name
BADGE_ACTION = (138, 90, 43)     # behind the action: cookie brown

COOKIE = Image.open(os.path.join(HERE, 'cookie.png')).convert('RGBA')


def hexc(rgb):
    return '#%02x%02x%02x' % rgb


def font(path, size):
    return ImageFont.truetype(path, size)


# --------------------------------------------------------------------------
# Raster helpers
# --------------------------------------------------------------------------

def background(w, h):
    """Diagonal gradient BG0 -> BG1, weighted 60% horizontal / 40% vertical."""
    hgrad = Image.linear_gradient('L').rotate(-90, expand=True).resize((w, h))
    vgrad = Image.linear_gradient('L').resize((w, h))
    t = ImageChops.add(hgrad.point(lambda v: v * 0.6), vgrad.point(lambda v: v * 0.4))
    bands = [t.point(lambda v, i=i: BG0[i] + (BG1[i] - BG0[i]) * v / 255) for i in range(3)]
    return Image.merge('RGB', bands).convert('RGBA')


def cookie_layer(height, radius=0.09, strength=0.75):
    """Cookie scaled to `height`, on a layer with a soft glow behind it.
    Returns (layer, pad) where pad is the glow margin around the cookie."""
    s = height / COOKIE.height
    c = COOKIE.resize((round(COOKIE.width * s), height), Image.LANCZOS)
    pad = round(height * 0.35)
    layer = Image.new('RGBA', (c.width + 2 * pad, c.height + 2 * pad), (0, 0, 0, 0))
    a = Image.new('L', layer.size, 0)
    a.paste(c.getchannel('A'), (pad, pad))
    a = a.filter(ImageFilter.GaussianBlur(height * radius)).point(lambda v: int(v * strength))
    tint = Image.new('RGBA', layer.size, GLOW + (0,))
    tint.putalpha(a)
    layer.alpha_composite(tint)
    layer.alpha_composite(c, (pad, pad))
    return layer, pad, c.size


def ink_left(f, s):
    """Pixels between the text origin and the first inked column, so lines
    of different sizes can be aligned on their ink rather than their origin."""
    size = f.size
    im = Image.new('L', (size * 4, size * 3), 0)
    ImageDraw.Draw(im).text((size, size * 2), s[0], font=f, fill=255, anchor='ls')
    bb = im.getbbox()
    return (bb[0] - size) if bb else 0


def text_line(d, x, y, s, f, fill):
    """Draw left-aligned text with its ink edge at x. Returns the origin x used."""
    ox = x - ink_left(f, s)
    d.text((ox, y), s, font=f, fill=fill, anchor='ls')
    return ox


def tracked_width(f, s, tracking):
    return sum(f.getlength(ch) for ch in s) + tracking * (len(s) - 1)


def draw_tracked(d, xy, s, f, fill, tracking):
    """Tracked text with its ink edge at x. Returns the origin x used."""
    x, y = xy
    x = ox = x - ink_left(f, s)
    for ch in s:
        d.text((x, y), ch, font=f, fill=fill, anchor='ls')
        x += f.getlength(ch) + tracking
    return ox


def draw_check(d, cx, cy, r):
    """Green check in a tinted circle, centred at (cx, cy)."""
    tint = tuple(int(BG0[i] * 0.84 + GREEN[i] * 0.16) for i in range(3))
    d.ellipse((cx - r, cy - r, cx + r, cy + r), fill=tint)
    k = r * 0.5
    d.line([(cx - k * 0.9, cy + k * 0.05), (cx - k * 0.2, cy + k * 0.7), (cx + k * 0.95, cy - k * 0.6)],
           fill=GREEN, width=max(2, round(r * 0.22)), joint='curve')


def rounded_panel(path, height, radius=14):
    panel = Image.open(path).convert('RGBA')
    s = height / panel.height
    p = panel.resize((round(panel.width * s), height), Image.LANCZOS)
    m = Image.new('L', p.size, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, p.width - 1, p.height - 1), radius, fill=255)
    p.putalpha(m)
    # Hairline border to lift the panel off the dark background.
    ImageDraw.Draw(p).rounded_rectangle((0, 0, p.width - 1, p.height - 1), radius,
                                        outline=(255, 255, 255, 36), width=1)
    return p


def paste_with_shadow(im, p, x, y, radius=14, blur=18, dy=8, opacity=170):
    sh = Image.new('RGBA', (p.width + 4 * blur, p.height + 4 * blur), (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle(
        (2 * blur, 2 * blur + dy, 2 * blur + p.width, 2 * blur + dy + p.height), radius,
        fill=(0, 0, 0, opacity))
    sh = sh.filter(ImageFilter.GaussianBlur(blur))
    im.alpha_composite(sh, (x - 2 * blur, y - 2 * blur))
    im.alpha_composite(p, (x, y))


# --------------------------------------------------------------------------
# SVG helpers
# --------------------------------------------------------------------------

def data_uri(path):
    with open(path, 'rb') as fh:
        return 'data:image/png;base64,' + base64.b64encode(fh.read()).decode('ascii')


def svg_defs(w, h, glow_std, with_panel):
    defs = f'''
  <defs>
    <linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="{w * 0.6:.0f}" y2="{h * 0.4 + h * 0.6:.0f}">
      <stop offset="0" stop-color="{hexc(BG0)}"/>
      <stop offset="1" stop-color="{hexc(BG1)}"/>
    </linearGradient>
    <filter id="glow" x="-50%" y="-50%" width="200%" height="200%" color-interpolation-filters="sRGB">
      <feGaussianBlur in="SourceAlpha" stdDeviation="{glow_std:.1f}" result="blur"/>
      <feFlood flood-color="{hexc(GLOW)}" flood-opacity="0.75"/>
      <feComposite in2="blur" operator="in" result="halo"/>
      <feMerge><feMergeNode in="halo"/><feMergeNode in="SourceGraphic"/></feMerge>
    </filter>'''
    if with_panel:
        defs += '''
    <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%" color-interpolation-filters="sRGB">
      <feDropShadow dx="0" dy="8" stdDeviation="18" flood-color="#000" flood-opacity="0.67"/>
    </filter>'''
    defs += '\n  </defs>\n'
    return defs


def svg_text(x, y, s, size, fill, weight=400, tracking=0, extra=''):
    ls = f' letter-spacing="{tracking}"' if tracking else ''
    return (f'  <text x="{x:.1f}" y="{y:.1f}" font-family="{SVG_FONT}" font-size="{size}" '
            f'font-weight="{weight}" fill="{hexc(fill)}"{ls}{extra}>{escape(s)}</text>\n')


def svg_check(cx, cy, r):
    tint = tuple(int(BG0[i] * 0.84 + GREEN[i] * 0.16) for i in range(3))
    k = r * 0.5
    pts = f'{cx - k * 0.9:.1f},{cy + k * 0.05:.1f} {cx - k * 0.2:.1f},{cy + k * 0.7:.1f} {cx + k * 0.95:.1f},{cy - k * 0.6:.1f}'
    return (f'  <circle cx="{cx:.1f}" cy="{cy:.1f}" r="{r}" fill="{hexc(tint)}"/>\n'
            f'  <polyline points="{pts}" fill="none" stroke="{hexc(GREEN)}" stroke-width="{max(2, round(r * 0.22))}" '
            f'stroke-linecap="round" stroke-linejoin="round"/>\n')


def svg_cookie(x, y, w, h):
    return (f'  <image x="{x:.1f}" y="{y:.1f}" width="{w:.1f}" height="{h:.1f}" filter="url(#glow)" '
            f'xlink:href="{data_uri(os.path.join(HERE, "cookie.png"))}"/>\n')


def svg_panel(path, x, y, w, h, radius=14):
    return (f'  <g filter="url(#shadow)">\n'
            f'    <clipPath id="panelClip"><rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{radius}"/></clipPath>\n'
            f'    <image x="{x}" y="{y}" width="{w}" height="{h}" clip-path="url(#panelClip)" '
            f'xlink:href="{data_uri(path)}"/>\n'
            f'    <rect x="{x + 0.5}" y="{y + 0.5}" width="{w - 1}" height="{h - 1}" rx="{radius}" '
            f'fill="none" stroke="#ffffff" stroke-opacity="0.14"/>\n'
            f'  </g>\n')


def write_svg(path, w, h, body, glow_std, with_panel):
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" '
           f'width="{w}" height="{h}" viewBox="0 0 {w} {h}">\n'
           + svg_defs(w, h, glow_std, with_panel)
           + f'  <rect width="{w}" height="{h}" fill="url(#bg)"/>\n'
           + body + '</svg>\n')
    with open(path, 'w') as fh:
        fh.write(svg)


# --------------------------------------------------------------------------
# Small tile 440x280
# --------------------------------------------------------------------------

def small_tile():
    W, H = 440, 280
    im = background(W, H)
    d = ImageDraw.Draw(im)

    f_word = font(BOLD, 48)
    f_tag  = font(REG, 12)
    tracking = 2.6

    # Text block metrics (two-line wordmark, rule, tracked tagline).
    line1, line2, tag = 'Cookie', 'Cutter', 'DROP COOKIES FASTER.'
    asc = f_word.getbbox('C')[3] - f_word.getbbox('C')[1]  # cap height
    step = 50          # baseline to baseline
    rule_gap = 18      # baseline of line2 -> rule
    tag_gap = 24       # rule -> tagline baseline
    text_w = max(f_word.getlength(line1), f_word.getlength(line2),
                 tracked_width(f_tag, tag, tracking))
    block_h = asc + step + rule_gap + 3 + tag_gap

    # Cookie with glow.
    cookie_h = 196
    layer, pad, (cw, ch) = cookie_layer(cookie_h)
    gap = 30

    # Centre the cookie + text group horizontally, each centred vertically.
    group_w = cw + gap + text_w
    gx = (W - group_w) / 2
    cx, cy = round(gx) - pad, round((H - ch) / 2) - pad
    im.alpha_composite(layer, (cx, cy))

    tx = gx + cw + gap
    top = (H - block_h) / 2
    y1 = top + asc
    y2 = y1 + step
    ry = y2 + rule_gap
    ty = ry + 3 + tag_gap

    x1 = text_line(d, tx, y1, line1, f_word, TITLE)
    x2 = text_line(d, tx, y2, line2, f_word, TITLE)
    d.rectangle((tx, ry, tx + 40, ry + 3), fill=ACCENT)
    xt = draw_tracked(d, (tx, ty), tag, f_tag, MUTED, tracking)

    im.convert('RGB').save(os.path.join(DIST, 'promo-small-440x280.png'), optimize=True)

    body  = svg_cookie(gx, (H - ch) / 2, cw, ch)
    body += svg_text(x1, y1, line1, 48, TITLE, 700)
    body += svg_text(x2, y2, line2, 48, TITLE, 700)
    body += f'  <rect x="{tx:.1f}" y="{ry:.1f}" width="40" height="3" fill="{hexc(ACCENT)}"/>\n'
    body += svg_text(xt, ty, tag, 12, MUTED, 400, tracking)
    write_svg(os.path.join(DIST, 'promo-small-440x280.svg'), W, H, body,
              glow_std=cookie_h * 0.09, with_panel=False)


# --------------------------------------------------------------------------
# Marquee 1400x560
# --------------------------------------------------------------------------

def marquee(panel_path, name, eyebrow=EYEBROW):
    """One marquee around the panel picture at `panel_path`, saved as `name`."""
    W, H = 1400, 560
    im = background(W, H)
    d = ImageDraw.Draw(im)

    # Right: side panel screenshot.
    panel_h = 460
    p = rounded_panel(panel_path, panel_h)
    px, py = W - p.width - 72, (H - panel_h) // 2
    paste_with_shadow(im, p, px, py)

    # Left: cookie, centred in the column left of the copy.
    cookie_h = 400
    layer, pad, (cw, ch) = cookie_layer(cookie_h)
    col_cx = 262
    im.alpha_composite(layer, (round(col_cx - cw / 2) - pad, round((H - ch) / 2) - pad))

    # Centre: copy column.
    x = 516
    f_eyebrow = font(BOLD, 14)
    f_word    = font(BOLD, 66)
    f_tag     = font(REG, 26)
    f_feat    = font(REG, 21)
    tag1, tag2 = 'Drop cookies faster.', 'Shrink your tracking footprint.'
    feats = ['Cap every cookie to a max age you choose',
             'Expire session cookies that never die',
             'Watch cookie activity live, delete by domain']

    # Vertical rhythm (baselines).
    y_eye  = 118
    y_word = y_eye + 72
    y_tag1 = y_word + 48
    y_tag2 = y_tag1 + 36
    y_rule = y_tag2 + 34
    y_feat = [y_rule + 44 + i * 40 for i in range(3)]

    # Letterspaced, but no wider than the longest feature line below it.
    room     = 34 + max(f_feat.getlength(s) for s in feats)
    tracking = min(3.2, (room - tracked_width(f_eyebrow, eyebrow, 0)) / (len(eyebrow) - 1))

    x_eye  = draw_tracked(d, (x, y_eye), eyebrow, f_eyebrow, ACCENT, tracking)
    x_word = text_line(d, x, y_word, 'CookieCutter', f_word, TITLE)
    x_tag1 = text_line(d, x, y_tag1, tag1, f_tag, ACCENT)
    x_tag2 = text_line(d, x, y_tag2, tag2, f_tag, MUTED)
    d.rectangle((x, y_rule, x + 440, y_rule + 1), fill=(255, 255, 255, 28))
    x_feat = []
    for yb, s in zip(y_feat, feats):
        draw_check(d, x + 11, yb - 7, 11)
        x_feat.append(text_line(d, x + 34, yb, s, f_feat, TITLE))

    im.convert('RGB').save(os.path.join(DIST, name + '.png'), optimize=True)

    body  = svg_cookie(col_cx - cw / 2, (H - ch) / 2, cw, ch)
    body += svg_text(x_eye, y_eye, eyebrow, 14, ACCENT, 700, round(tracking, 2))
    body += svg_text(x_word, y_word, 'CookieCutter', 66, TITLE, 700)
    body += svg_text(x_tag1, y_tag1, tag1, 26, ACCENT)
    body += svg_text(x_tag2, y_tag2, tag2, 26, MUTED)
    body += f'  <rect x="{x}" y="{y_rule}" width="440" height="1" fill="#ffffff" fill-opacity="0.11"/>\n'
    for yb, s, xf in zip(y_feat, feats, x_feat):
        body += svg_check(x + 11, yb - 7, 11)
        body += svg_text(xf, yb, s, 21, TITLE)
    body += svg_panel(panel_path, px, py, p.width, p.height)
    write_svg(os.path.join(DIST, name + '.svg'), W, H, body,
              glow_std=cookie_h * 0.09, with_panel=True)


def badge(name, logo, label, action):
    """A two-part badge, SVG only: it is small, and has to stay sharp at any zoom."""
    H, SIZE, PAD, TRACK, LOGO, GAP = 28, 11, 12, 1.2, 14, 7
    with open(os.path.join(HERE, logo), encoding='utf-8') as fh:
        outline = re.search(r'<path d="([^"]+)"', fh.read()).group(1)
    f = font(BOLD, SIZE)
    # Each part: its word, its colour, where it starts, how wide it is, and
    # where in it the word starts. The logo goes ahead of the store's name.
    parts, x = [], 0
    for s, fill, lead in ((label.upper(), BADGE_LABEL, LOGO + GAP), (action.upper(), BADGE_ACTION, 0)):
        text_w = tracked_width(f, s, TRACK)
        parts.append((s, fill, x, lead + text_w + 2 * PAD, x + PAD + lead, text_w))
        x += parts[-1][3]
    W = round(x)
    body = ''.join(f'    <rect x="{px:.1f}" width="{pw + 1:.1f}" height="{H}" fill="{hexc(fill)}"/>\n'
                   for s, fill, px, pw, tx, tw in parts)
    body += (f'    <path transform="translate({PAD} {(H - LOGO) / 2:g}) scale({LOGO / 24:.4f})" '
             f'fill="{hexc(TITLE)}" d="{outline}"/>\n')
    # textLength holds each word to the width measured here, whatever font
    # the reader's browser ends up drawing it in.
    text = ''.join(f'    <text x="{tx:.1f}" y="{H / 2 + SIZE * 0.36:.1f}" textLength="{tw:.1f}">{escape(s)}</text>\n'
                   for s, fill, px, pw, tx, tw in parts)
    title = escape(f'{label}: {action.lower()}')
    with open(os.path.join(DIST, name + '.svg'), 'w', encoding='utf-8', newline='\n') as fh:
        fh.write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}" '
                 f'role="img" aria-label="{title}">\n'
                 f'  <title>{title}</title>\n'
                 f'  <clipPath id="edge"><rect width="{W}" height="{H}" rx="4"/></clipPath>\n'
                 f'  <g clip-path="url(#edge)">\n{body}  </g>\n'
                 f'  <g font-family="{SVG_FONT}" font-size="{SIZE}" font-weight="700" fill="{hexc(TITLE)}">\n{text}  </g>\n'
                 f'</svg>\n')
    return name + '.svg'


if __name__ == '__main__':
    os.makedirs(DIST, exist_ok=True)
    for b in BADGES:
        print(os.path.join(DIST, badge(*b)))
    small_tile()
    names = ['promo-small-440x280']
    # panel.png gives the plain marquee, panel-firefox.png the "-firefox" one, and so on.
    for path in sorted(glob.glob(os.path.join(HERE, 'panel*.png'))):
        names.append('promo-marquee-1400x560' + os.path.basename(path)[len('panel'):-len('.png')])
        marquee(path, names[-1], EYEBROW_EDGE if names[-1].endswith('-edge') else EYEBROW)
    names.append('promo-readme-1400x560')
    marquee(os.path.join(HERE, 'panel.png'), names[-1], EYEBROW_README)
    for n in names:
        for ext in ['png', 'svg']:
            path = os.path.join(DIST, f'{n}.{ext}')
            print(f'{path}  {os.path.getsize(path) // 1024} KB')
