import { Shape, ShapeKind, uid } from "./model";
import { XY, dist, rectOf, segDist, shapeOutline } from "./geometry";

function simplify(pts: XY[], tol: number): XY[] {
  if (pts.length < 3) return pts;
  let max = 0, idx = 0;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = segDist(pts[i], pts[0], pts[pts.length - 1]);
    if (d > max) { max = d; idx = i; }
  }
  if (max <= tol) return [pts[0], pts[pts.length - 1]];
  return [...simplify(pts.slice(0, idx + 1), tol).slice(0, -1), ...simplify(pts.slice(idx), tol)];
}

function fitError(pts: XY[], outline: XY[]): number {
  let sum = 0;
  for (const p of pts) {
    let m = Infinity;
    for (let i = 0; i < outline.length; i++) m = Math.min(m, segDist(p, outline[i], outline[(i + 1) % outline.length]));
    sum += m;
  }
  return sum / pts.length;
}

/** Turn a rough freehand stroke into a clean shape, or null when nothing fits well. */
export function recognize(raw: ArrayLike<number>[], color: string, size: number): Shape | null {
  const pts: XY[] = raw.map((p) => [p[0], p[1]]);
  if (pts.length < 3) return null;
  const r = rectOf(pts), diag = Math.hypot(r.w, r.h);
  if (diag < 15) return null;
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += dist(pts[i - 1], pts[i]);
  const a = pts[0], b = pts[pts.length - 1];
  const base = { id: uid(), type: "shape" as const, rot: 0, color, size, fill: null, dashed: false };

  if (dist(a, b) / len > 0.94) {
    let dx = b[0] - a[0], dy = b[1] - a[1];
    if (Math.abs(dy) < Math.abs(dx) * 0.07) dy = 0;
    if (Math.abs(dx) < Math.abs(dy) * 0.07) dx = 0;
    return { ...base, kind: "line", x: a[0], y: a[1], w: dx, h: dy };
  }
  if (dist(a, b) > diag * 0.25 || r.w < 8 || r.h < 8) return null;

  const box = (kind: ShapeKind): Shape => ({ ...base, kind, x: r.x, y: r.y, w: r.w, h: r.h });
  const candidates: Shape[] = [box("ellipse"), box("rect"), box("diamond")];

  // Split at the point farthest from the start so the simplifier works on a closed loop.
  let far = 0;
  pts.forEach((p, i) => { if (dist(p, a) > dist(pts[far], a)) far = i; });
  const tol = diag * 0.06;
  let v = [...simplify(pts.slice(0, far + 1), tol).slice(0, -1), ...simplify(pts.slice(far), tol)];
  if (v.length > 2 && dist(v[0], v[v.length - 1]) < diag * 0.25) v = v.slice(0, -1);
  v = v.filter((p, i) => segDist(p, v[(i + v.length - 1) % v.length], v[(i + 1) % v.length]) > tol);
  if (v.length === 3 || v.length === 4) {
    candidates.push({ ...box("poly"), poly: v.map((p) => [(p[0] - r.x) / r.w, (p[1] - r.y) / r.h]) });
  }

  let best: Shape | null = null, bestErr = Infinity;
  for (const c of candidates) {
    // A free polygon has more freedom to fit, so it must beat the regular shapes clearly.
    const err = fitError(pts, shapeOutline(c)) * (c.kind === "poly" ? 1.35 : 1);
    if (err < bestErr) { bestErr = err; best = c; }
  }
  return bestErr < diag * 0.045 ? best : null;
}
