"""Static design sketches only; no extension code or data is loaded."""
from pathlib import Path
import math
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).parent
SCALE = 2
BG = '#20242B'
SURFACE = '#2A3039'
FG = '#E3E7EF'
MUTED = '#A4AFBE'
ACCENT = '#85BEF5'
SOURCE = '#8AC9AC'
LINE = '#5D697A'
RULE = '#363D48'
FONTS = Path('C:/Windows/Fonts')


class Canvas:
    def __init__(self, width, height):
        self.width, self.height = width, height
        self.image = Image.new('RGB', (width * SCALE, height * SCALE), BG)
        self.draw = ImageDraw.Draw(self.image)

    def font(self, size, kind='ui'):
        name = {'ui': 'segoeui.ttf', 'bold': 'seguisb.ttf', 'code': 'consola.ttf'}[kind]
        return ImageFont.truetype(str(FONTS / name), round(size * SCALE))

    def text(self, x, y, value, size=14, color=FG, kind='ui', align='left'):
        f = self.font(size, kind)
        if align == 'center':
            x -= self.draw.textlength(value, font=f) / SCALE / 2
        if align == 'right':
            x -= self.draw.textlength(value, font=f) / SCALE
        self.draw.text((round(x * SCALE), round(y * SCALE)), value, font=f, fill=color, anchor='lt')

    def line(self, points, color=RULE, width=1):
        self.draw.line([(round(x * SCALE), round(y * SCALE)) for x, y in points], fill=color, width=round(width * SCALE), joint='curve')

    def rect(self, x, y, width, height, fill=SURFACE, radius=5, outline=None):
        self.draw.rounded_rectangle((x*SCALE, y*SCALE, (x+width)*SCALE, (y+height)*SCALE), radius=radius*SCALE, fill=fill, outline=outline, width=SCALE)

    def dot(self, x, y, radius=5, color=FG):
        self.draw.ellipse(((x-radius)*SCALE, (y-radius)*SCALE, (x+radius)*SCALE, (y+radius)*SCALE), fill=color)

    def arrow(self, points, color=LINE, width=1.6, head=7):
        self.line(points, color, width)
        a, b = points[-2], points[-1]
        angle = math.atan2(b[1]-a[1], b[0]-a[0])
        self.line([(b[0]-head*math.cos(angle-.48), b[1]-head*math.sin(angle-.48)), b,
                   (b[0]-head*math.cos(angle+.48), b[1]-head*math.sin(angle+.48))], color, width)

    def curve(self, p0, p1, p2, p3, color=LINE, width=1.5):
        points = []
        for i in range(61):
            t, u = i/60, 1-i/60
            points.append((u**3*p0[0]+3*u*u*t*p1[0]+3*u*t*t*p2[0]+t**3*p3[0],
                           u**3*p0[1]+3*u*u*t*p1[1]+3*u*t*t*p2[1]+t**3*p3[1]))
        self.arrow(points, color, width)

    def check(self, x, y, size=13):
        self.rect(x, y, size, size, ACCENT, 3)
        self.line([(x+3, y+7), (x+5.5, y+9.5), (x+10.5, y+3.5)], BG, 1.5)

    def save(self, name):
        self.image.resize((self.width, self.height), Image.Resampling.LANCZOS).save(ROOT / name)


def chevron(c, x, y, color=MUTED):
    c.line([(x, y), (x+4, y+4), (x+8, y)], color, 1.3)


def refresh_icon(c, x, y):
    points = [(x+9*math.cos(math.radians(a)), y+9*math.sin(math.radians(a))) for a in range(20, 320, 5)]
    c.arrow(points, MUTED, 1.5, head=4.5)


def header(c, selected='Connexions', narrow=False):
    c.text(30, 23, 'V', 17, ACCENT, 'code')
    c.text(57, 22, 'controller.vhd', 16, FG, 'bold')
    c.text(57, 48, 'examples', 12, MUTED)
    if narrow:
        c.text(319, 25, 'rtl', 13, MUTED)
        chevron(c, 341, 29)
        refresh_icon(c, 443, 33)
        c.text(482, 24, '···', 20, MUTED)
    else:
        c.text(300, 25, 'rtl', 13, MUTED)
        chevron(c, 323, 30)
        refresh_icon(c, c.width-96, 33)
        c.text(c.width-57, 24, '···', 20, MUTED)
    tabs = [('Connexions', 30), ('FSM', 164), ('Hiérarchie', 238), ('Ports et signaux', 359)]
    if narrow:
        tabs = tabs[:3]
    for title, x in tabs:
        c.text(x, 91, title, 14, FG if title == selected else MUTED, 'bold' if title == selected else 'ui')
        if title == selected:
            c.line([(x, 124), (x+c.draw.textlength(title, font=c.font(14, 'bold'))/SCALE, 124)], ACCENT, 2.5)
    c.line([(0, 125), (c.width, 125)], RULE)
    c.text(c.width-84, 91, 'Vues', 13, MUTED)
    chevron(c, c.width-42, 97)


def zoom(c, y, narrow=False):
    start = c.width-248
    c.text(start, y-2, '−', 20, MUTED)
    c.text(start+35, y+1, '100 %', 12, MUTED)
    c.text(start+91, y-2, '+', 20, MUTED)
    c.text(start+152, y+1, 'Cadrer', 13, FG)


def connections():
    c = Canvas(1280, 800)
    header(c)
    c.text(30, 155, 'Dossiers du projet', 13, FG)
    chevron(c, 145, 160)
    c.text(178, 155, 'examples', 12, MUTED)
    c.check(1091, 153)
    c.text(1113, 154, 'Suivre le curseur', 12, MUTED)
    c.text(30, 215, 'Origine du signal', 13, MUTED)
    c.text(30, 245, 'clk', 25, FG, 'code')
    chevron(c, 112, 257, FG)
    c.text(145, 254, 'entrée', 12, MUTED)

    y = 414
    xs = [170, 630, 1090]
    for a, b in zip(xs, xs[1:]):
        c.arrow([(a+12, y), (b-16, y)], LINE, 1.5)
    c.dot(xs[0], y, 6, SOURCE)
    c.dot(xs[1], y, 5, MUTED)
    c.dot(xs[2], y, 7, ACCENT)
    c.text(xs[0], 374, 'Source', 12, SOURCE, align='center')
    c.text(xs[2], 374, 'Port sélectionné', 12, ACCENT, align='center')
    labels = [
        ('demo.clock', 'demo.vhd', SOURCE),
        ('bridge.clk', 'bridge.vhd', FG),
        ('controller.clk', 'controller.vhd', ACCENT),
    ]
    for x, (name, file, color) in zip(xs, labels):
        c.text(x, 448, name, 16, color, 'code', 'center')
        c.text(x, 480, file, 13, MUTED, align='center')

    zoom(c, 647)
    c.text(30, 734, '›', 22, MUTED)
    c.text(52, 740, 'Chemin dans le projet', 13, FG)
    c.text(1206, 740, 'Références', 13, MUTED, align='right')
    c.save('connexions.png')


def fsm():
    c = Canvas(1280, 800)
    header(c, 'FSM')
    c.text(30, 155, 'Machine d’état', 13, MUTED)
    c.text(30, 187, 'state', 25, FG, 'code')
    chevron(c, 120, 199, FG)
    c.text(30, 227, '3 états', 12, MUTED)
    c.check(1091, 153)
    c.text(1113, 154, 'Suivre le curseur', 12, MUTED)

    # One selected state; only its local transitions receive the accent.
    c.curve((685, 377), (770, 405), (811, 444), (829, 477), ACCENT, 1.7)
    c.curve((805, 539), (686, 579), (578, 579), (471, 540), ACCENT, 1.7)
    c.curve((441, 476), (455, 417), (535, 373), (585, 370), LINE, 1.3)
    c.curve((901, 503), (982, 439), (992, 603), (899, 546), ACCENT, 1.5)
    c.arrow([(640, 312), (640, 333)], LINE, 1.4)
    c.text(640, 296, 'reset', 11, MUTED, align='center')

    c.text(786, 411, "start_i = '1'", 12, ACCENT, 'code')
    c.text(640, 596, "ready_s = '1'", 12, ACCENT, 'code', 'center')
    for x, y, name, selected in [(640, 366, 'IDLE', False), (420, 517, 'FINISH', False), (860, 517, 'RUN', True)]:
        c.rect(x-55, y-33, 110, 66, '#303E50' if selected else SURFACE, 29, ACCENT if selected else None)
        c.text(x, y-8, name, 15, ACCENT if selected else FG, 'code', 'center')

    zoom(c, 647)
    c.text(30, 734, '›', 22, MUTED)
    c.text(52, 740, 'Transitions et conditions', 13, FG)
    c.save('fsm.png')


def narrow():
    c = Canvas(540, 860)
    header(c, narrow=True)
    c.text(30, 155, 'Dossiers du projet', 13, FG)
    chevron(c, 145, 160)
    c.text(178, 155, 'examples', 12, MUTED)
    c.check(359, 153)
    c.text(381, 154, 'Suivre le curseur', 12, MUTED)
    c.text(30, 215, 'Origine du signal', 13, MUTED)
    c.text(30, 245, 'clk', 25, FG, 'code')
    chevron(c, 112, 257, FG)
    c.text(145, 254, 'entrée', 12, MUTED)
    x = 55
    ys = [358, 491, 624]
    for a, b in zip(ys, ys[1:]):
        c.arrow([(x, a+13), (x, b-16)], LINE, 1.5)
    rows = [
        ('demo.clock', 'demo.vhd', 'Source', SOURCE),
        ('bridge.clk', 'bridge.vhd', '', FG),
        ('controller.clk', 'controller.vhd', 'Port sélectionné', ACCENT),
    ]
    for y, (name, file, role, color) in zip(ys, rows):
        c.dot(x, y, 6 if role else 5, color if role else MUTED)
        if role:
            c.text(91, y-31, role, 12, color)
        c.text(91, y-7, name, 16, color, 'code')
        c.text(91, y+21, file, 13, MUTED)
    zoom(c, 728)
    c.text(30, 801, '›', 22, MUTED)
    c.text(52, 807, 'Chemin dans le projet', 13, FG)
    c.save('panneau-etroit.png')


if __name__ == '__main__':
    connections()
    fsm()
    narrow()
