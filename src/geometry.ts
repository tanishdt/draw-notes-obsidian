import { Obj, Pt, Shape, Stroke, uid } from "./model";

export type XY = [number, number];
export interface Rect { x: number; y: number; w: number; h: number }

export const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function segDist(p: ArrayLike<number>, a: ArrayLike<number>, b: ArrayLike<number>): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

export function rotate(p: XY, c: XY, a: number): XY {
  const s = Math.sin(a), co = Math.cos(a), x = p[0] - c[0], y = p[1] - c[1];
  return [c[0] + x * co - y * s, c[1] + x * s + y * co];
}

export function rectOf(points: ArrayLike<number>[]): Rect {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) {
    x0 = Math.min(x0, p[0]); y0 = Math.min(y0, p[1]); x1 = Math.max(x1, p[0]); y1 = Math.max(y1, p[1]);
  }
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export const isLine = (o: Shape) => o.kind === "line" || o.kind === "arrow" || o.kind === "double-arrow";

/** Vertices of a shape in page coordinates, rotation applied. */
export function shapeOutline(o: Shape): XY[] {
  const { x, y, w, h } = o;
  let pts: XY[];
  if (isLine(o)) pts = [[x, y], [x + w, y + h]];
  else if (o.kind === "rect") pts = [[x, y], [x + w, y], [x + w, y + h], [x, y + h]];
  else if (o.kind === "triangle") pts = [[x + w / 2, y], [x + w, y + h], [x, y + h]];
  else if (o.kind === "diamond") pts = [[x + w / 2, y], [x + w, y + h / 2], [x + w / 2, y + h], [x, y + h / 2]];
  else if (o.kind === "poly") pts = (o.poly ?? []).map(([u, v]) => [x + u * w, y + v * h]);
  else if (o.kind === "star") {
    pts = [];
    for (let i = 0; i < 10; i++) {
      const a = -Math.PI / 2 + (i * Math.PI) / 5, r = i % 2 ? 0.2 : 0.5;
      pts.push([x + w / 2 + Math.cos(a) * r * w, y + h / 2 + Math.sin(a) * r * h]);
    }
  } else {
    pts = [];
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      pts.push([x + w / 2 + (Math.cos(a) * w) / 2, y + h / 2 + (Math.sin(a) * h) / 2]);
    }
  }
  const c: XY = [x + w / 2, y + h / 2];
  return o.rot ? pts.map((p) => rotate(p, c, o.rot)) : pts;
}

/** Four corners of a text or image box. */
export function corners(o: { x: number; y: number; w: number; h: number; rot: number }): XY[] {
  const c: XY = [o.x + o.w / 2, o.y + o.h / 2];
  return ([[o.x, o.y], [o.x + o.w, o.y], [o.x + o.w, o.y + o.h], [o.x, o.y + o.h]] as XY[]).map((p) => rotate(p, c, o.rot));
}

export function bounds(o: Obj): Rect {
  if (o.type === "stroke") {
    const r = rectOf(o.pts), m = o.size / 2;
    return { x: r.x - m, y: r.y - m, w: r.w + o.size, h: r.h + o.size };
  }
  return rectOf(o.type === "shape" ? shapeOutline(o) : corners(o));
}

export function unionRect(rs: Rect[]): Rect | null {
  if (!rs.length) return null;
  return rectOf(rs.flatMap((r) => [[r.x, r.y], [r.x + r.w, r.y + r.h]]));
}

export function inPolygon(p: ArrayLike<number>, poly: ArrayLike<number>[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function nearPath(p: XY, pts: ArrayLike<number>[], closed: boolean, r: number): boolean {
  if (pts.length === 1) return dist(p, pts[0]) <= r;
  const n = closed ? pts.length : pts.length - 1;
  for (let i = 0; i < n; i++) if (segDist(p, pts[i], pts[(i + 1) % pts.length]) <= r) return true;
  return false;
}

export function hit(o: Obj, p: XY, r: number): boolean {
  if (o.type === "stroke") return nearPath(p, o.pts, false, r + o.size / 2);
  if (o.type === "shape") {
    const v = shapeOutline(o);
    if (isLine(o)) return nearPath(p, v, false, r + o.size / 2);
    return nearPath(p, v, true, r + o.size / 2) || (!!o.fill && inPolygon(p, v));
  }
  const v = corners(o);
  return inPolygon(p, v) || nearPath(p, v, true, r);
}

/** An object is selected when most of its outline lies inside the lasso. */
export function inLasso(o: Obj, lasso: XY[]): boolean {
  const pts: ArrayLike<number>[] = o.type === "stroke" ? o.pts : o.type === "shape" ? shapeOutline(o) : corners(o);
  let n = 0;
  for (const p of pts) if (inPolygon(p, lasso)) n++;
  return n >= pts.length * 0.6;
}

/** Partial eraser: returns the pieces of a stroke that survive a circle at p. */
export function eraseFromStroke(s: Stroke, p: XY, r: number): Stroke[] | null {
  const rr = r + s.size / 2;
  if (!nearPath(p, s.pts, false, rr)) return null;
  const dense: Pt[] = [s.pts[0]];
  const step = Math.max(1, r / 4);
  for (let i = 1; i < s.pts.length; i++) {
    const a = s.pts[i - 1], b = s.pts[i], n = Math.max(1, Math.ceil(dist(a, b) / step));
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      dense.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
  }
  const out: Stroke[] = [];
  let run: Pt[] = [];
  const flush = () => {
    if (run.length > 1) out.push({ ...s, id: uid(), pts: run });
    run = [];
  };
  for (const q of dense) if (dist(q, p) <= rr) flush(); else run.push(q);
  flush();
  return out;
}

export function translate(o: Obj, dx: number, dy: number): Obj {
  if (o.type === "stroke") return { ...o, pts: o.pts.map((p) => [p[0] + dx, p[1] + dy, p[2]] as Pt) };
  return { ...o, x: o.x + dx, y: o.y + dy };
}

export function scaleObj(o: Obj, anchor: XY, sx: number, sy: number): Obj {
  const fx = (x: number) => anchor[0] + (x - anchor[0]) * sx;
  const fy = (y: number) => anchor[1] + (y - anchor[1]) * sy;
  const k = Math.sqrt(Math.abs(sx * sy));
  if (o.type === "stroke") return { ...o, size: o.size * k, pts: o.pts.map((p) => [fx(p[0]), fy(p[1]), p[2]] as Pt) };
  const w = o.w * sx, h = o.h * sy;
  const cx = fx(o.x + o.w / 2), cy = fy(o.y + o.h / 2);
  const box = { ...o, x: cx - w / 2, y: cy - h / 2, w, h };
  if (box.type === "text") box.fontSize *= k;
  if (box.type === "shape") box.size *= k;
  return box;
}

export function rotateObj(o: Obj, c: XY, a: number): Obj {
  if (o.type === "stroke") {
    return { ...o, pts: o.pts.map((p) => { const q = rotate([p[0], p[1]], c, a); return [q[0], q[1], p[2]] as Pt; }) };
  }
  if (o.type === "shape" && isLine(o)) {
    const [s, e] = shapeOutline(o).map((p) => rotate(p, c, a));
    return { ...o, rot: 0, x: s[0], y: s[1], w: e[0] - s[0], h: e[1] - s[1] };
  }
  const m = rotate([o.x + o.w / 2, o.y + o.h / 2], c, a);
  return { ...o, x: m[0] - o.w / 2, y: m[1] - o.h / 2, rot: o.rot + a };
}
