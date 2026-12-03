import { getStroke } from "perfect-freehand";
import { Doc, Obj, Page, Shape, Stroke, TextObj } from "./model";
import { Rect, XY, bounds, isLine, shapeOutline, unionRect } from "./geometry";

const f = (n: number) => Math.round(n * 100) / 100;

export const FONT = "Inter, system-ui, -apple-system, Segoe UI, sans-serif";

export const isDark = (hex: string) => {
  const n = parseInt(hex.slice(1), 16);
  return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 110;
};

export const opacityOf = (o: Obj) => (o.type !== "stroke" ? 1 : o.tool === "highlighter" ? 0.38 : o.tool === "pencil" ? 0.72 : 1);

const strokeCache = new WeakMap<Stroke, string>();

/** Filled outline of a pen stroke as SVG path data. Canvas and SVG export both use this. */
export function strokePath(s: Stroke, done = true): string {
  const cached = done ? strokeCache.get(s) : undefined;
  if (cached !== undefined) return cached;
  const thinning = { pen: 0.5, fountain: 0.75, pencil: 0.25, highlighter: 0 }[s.tool];
  const outline = getStroke(s.pts, {
    size: s.size, thinning, smoothing: 0.5, streamline: s.tool === "highlighter" ? 0.35 : 0.25,
    simulatePressure: s.sim && s.tool !== "highlighter", last: done,
    start: { taper: s.tool === "fountain" ? s.size * 3 : 0, cap: true },
    end: { taper: s.tool === "fountain" ? s.size * 3 : 0, cap: true },
  });
  let d = "";
  if (outline.length > 2) {
    d = `M${f(outline[0][0])} ${f(outline[0][1])}Q`;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i], b = outline[(i + 1) % outline.length];
      d += `${f(a[0])} ${f(a[1])} ${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)} `;
    }
    d += "Z";
  }
  if (done) strokeCache.set(s, d);
  return d;
}

export function shapePath(o: Shape): string {
  const v = shapeOutline(o);
  if (!v.length) return "";
  let d = "M" + v.map((p) => `${f(p[0])} ${f(p[1])}`).join("L");
  if (!isLine(o)) return d + "Z";
  const head = (tip: XY, from: XY) => {
    const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]), l = 8 + o.size * 2.5;
    const p = (da: number) => `${f(tip[0] - l * Math.cos(a + da))} ${f(tip[1] - l * Math.sin(a + da))}`;
    return `M${p(0.45)}L${f(tip[0])} ${f(tip[1])}L${p(-0.45)}`;
  };
  if (o.kind !== "line") d += head(v[1], v[0]);
  if (o.kind === "double-arrow") d += head(v[0], v[1]);
  return d;
}

type Measure = (s: string) => number;

export function wrapText(text: string, width: number, measure: Measure): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(\s+)/)) {
      if (line.trim() && measure(line + word) > width && word.trim()) { lines.push(line.trimEnd()); line = ""; }
      else if (!line && lines.length && !word.trim() && word) continue;
      line += word;
      while (measure(line) > width && line.length > 1) {
        let i = line.length - 1;
        while (i > 1 && measure(line.slice(0, i)) > width) i--;
        lines.push(line.slice(0, i)); line = line.slice(i);
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

let measureCtx: CanvasRenderingContext2D | null = null;
export function textLines(o: TextObj): string[] {
  measureCtx ??= document.createElement("canvas").getContext("2d");
  const c = measureCtx!;
  c.font = `${o.fontSize}px ${FONT}`;
  return wrapText(o.text, Math.max(10, o.w - 12), (s) => c.measureText(s).width);
}
export const textHeight = (o: TextObj) => textLines(o).length * o.fontSize * 1.35 + 12;

/** Paper rules as path data (lines) and dot positions, limited to the visible area. */
export function paperMarks(page: Page, area: Rect): { lines: string; accent: string; dots: XY[] } {
  let lines = "", accent = "";
  const dots: XY[] = [];
  const x1 = area.x + area.w, y1 = area.y + area.h;
  const hline = (y: number) => (lines += `M${f(area.x)} ${f(y)}H${f(x1)}`);
  const vline = (x: number) => (lines += `M${f(x)} ${f(area.y)}V${f(y1)}`);
  const each = (from: number, step: number, to: number, fn: (v: number) => void) => {
    for (let v = Math.ceil(from / step) * step; v < to; v += step) fn(v);
  };
  if (page.paper === "ruled") each(Math.max(area.y, page.infinite ? area.y : 60), 32, y1, hline);
  if (page.paper === "grid") { each(area.y, 28, y1, hline); each(area.x, 28, x1, vline); }
  if (page.paper === "dotted") each(area.y, 28, y1, (y) => each(area.x, 28, x1, (x) => dots.push([x, y])));
  if (page.paper === "cornell") {
    const foot = page.height - 192;
    each(96, 32, Math.min(foot, y1), hline);
    accent = `M0 96H${page.width}M0 ${foot}H${page.width}M${f(page.width * 0.28)} 96V${foot}`;
  }
  if (page.paper === "music") each(area.y, 96, y1, (y) => { for (let i = 0; i < 5; i++) hline(y + 24 + i * 10); });
  return { lines, accent, dots };
}

export type Images = (asset: string) => HTMLImageElement | null;

export function drawPaper(c: CanvasRenderingContext2D, page: Page, area: Rect, images: Images) {
  c.fillStyle = page.color;
  c.fillRect(area.x, area.y, area.w, area.h);
  if (page.bg) {
    const img = images(page.bg);
    if (img) c.drawImage(img, 0, 0, page.width, page.height);
    return;
  }
  const m = paperMarks(page, area), dark = isDark(page.color);
  c.lineWidth = 1;
  c.strokeStyle = dark ? "rgba(255,255,255,.13)" : "rgba(40,90,160,.18)";
  if (m.lines) c.stroke(new Path2D(m.lines));
  c.strokeStyle = "rgba(200,70,70,.45)";
  if (m.accent) c.stroke(new Path2D(m.accent));
  c.fillStyle = dark ? "rgba(255,255,255,.25)" : "rgba(40,60,90,.3)";
  for (const [x, y] of m.dots) c.fillRect(x - 1, y - 1, 2, 2);
}

export function drawObject(c: CanvasRenderingContext2D, o: Obj, images: Images, done = true) {
  c.save();
  c.globalAlpha = opacityOf(o);
  if (o.type === "stroke") {
    c.fillStyle = o.color;
    c.fill(new Path2D(strokePath(o, done)));
  } else if (o.type === "shape") {
    const p = new Path2D(shapePath(o));
    if (o.fill && !isLine(o)) { c.fillStyle = o.fill; c.globalAlpha = 0.3; c.fill(p); c.globalAlpha = 1; }
    c.strokeStyle = o.color; c.lineWidth = o.size; c.lineCap = "round"; c.lineJoin = "round";
    if (o.dashed) c.setLineDash([o.size * 3, o.size * 2.5]);
    c.stroke(p);
  } else {
    c.translate(o.x + o.w / 2, o.y + o.h / 2);
    c.rotate(o.rot);
    c.translate(-o.w / 2, -o.h / 2);
    if (o.type === "image") {
      const img = images(o.asset);
      if (img) c.drawImage(img, 0, 0, o.w, o.h);
    } else {
      if (o.bg) { c.fillStyle = o.bg; c.fillRect(0, 0, o.w, o.h); }
      c.fillStyle = o.color; c.font = `${o.fontSize}px ${FONT}`; c.textBaseline = "top";
      textLines(o).forEach((l, i) => c.fillText(l, 6, 6 + i * o.fontSize * 1.35 + o.fontSize * 0.15));
    }
  }
  c.restore();
}

/** Area to export: the page itself, or the content bounds on an infinite page. */
export function pageArea(page: Page): Rect {
  if (!page.infinite) return { x: 0, y: 0, w: page.width, h: page.height };
  const u = unionRect(page.objects.map(bounds));
  if (!u) return { x: 0, y: 0, w: page.width, h: page.height };
  return { x: u.x - 32, y: u.y - 32, w: u.w + 64, h: u.h + 64 };
}

const esc = (s: string) => s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]!);

export function pageSvg(doc: Doc, page: Page, lines: (o: TextObj) => string[] = textLines): string {
  const a = pageArea(page), dark = isDark(page.color);
  let b = `<rect x="${f(a.x)}" y="${f(a.y)}" width="${f(a.w)}" height="${f(a.h)}" fill="${esc(page.color)}"/>`;
  const image = (asset: string, w: number, h: number) =>
    `<image href="${esc(doc.assets[asset] ?? "")}" width="${f(w)}" height="${f(h)}" preserveAspectRatio="none"/>`;
  if (page.bg) b += image(page.bg, page.width, page.height);
  else {
    const m = paperMarks(page, a);
    if (m.lines) b += `<path d="${m.lines}" fill="none" stroke="${dark ? "#fff" : "#285aa0"}" stroke-opacity="${dark ? 0.13 : 0.18}"/>`;
    if (m.accent) b += `<path d="${m.accent}" fill="none" stroke="#c84646" stroke-opacity=".45"/>`;
    for (const [x, y] of m.dots) b += `<rect x="${f(x - 1)}" y="${f(y - 1)}" width="2" height="2" fill="${dark ? "#fff" : "#283c5a"}" fill-opacity=".3"/>`;
  }
  for (const o of page.objects) {
    if (o.type === "stroke") b += `<path d="${strokePath(o)}" fill="${esc(o.color)}" fill-opacity="${opacityOf(o)}"/>`;
    else if (o.type === "shape") {
      const fill = o.fill && !isLine(o) ? `fill="${esc(o.fill)}" fill-opacity=".3"` : `fill="none"`;
      b += `<path d="${shapePath(o)}" ${fill} stroke="${esc(o.color)}" stroke-width="${f(o.size)}" stroke-linecap="round" stroke-linejoin="round"${o.dashed ? ` stroke-dasharray="${f(o.size * 3)} ${f(o.size * 2.5)}"` : ""}/>`;
    } else {
      let inner: string;
      if (o.type === "image") inner = image(o.asset, o.w, o.h);
      else {
        inner = o.bg ? `<rect width="${f(o.w)}" height="${f(o.h)}" fill="${esc(o.bg)}"/>` : "";
        lines(o).forEach((l, i) => {
          inner += `<text x="6" y="${f(6 + i * o.fontSize * 1.35 + o.fontSize)}" font-family="${FONT}" font-size="${f(o.fontSize)}" fill="${esc(o.color)}" xml:space="preserve">${esc(l)}</text>`;
        });
      }
      b += `<g transform="translate(${f(o.x + o.w / 2)} ${f(o.y + o.h / 2)}) rotate(${f((o.rot * 180) / Math.PI)}) translate(${f(-o.w / 2)} ${f(-o.h / 2)})">${inner}</g>`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${f(a.x)} ${f(a.y)} ${f(a.w)} ${f(a.h)}" width="${f(a.w)}" height="${f(a.h)}">${b}</svg>`;
}
