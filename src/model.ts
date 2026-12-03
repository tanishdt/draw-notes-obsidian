export type Pt = [number, number, number]; // x, y, pressure

export type PenKind = "pen" | "fountain" | "pencil" | "highlighter";
export type ShapeKind = "line" | "arrow" | "double-arrow" | "rect" | "ellipse" | "triangle" | "diamond" | "star" | "poly";
export type Paper = "blank" | "ruled" | "grid" | "dotted" | "cornell" | "music";
export type PageSize = "a4" | "a4-landscape" | "letter" | "wide" | "infinite";

export interface Stroke {
  id: string; type: "stroke"; tool: PenKind; color: string; size: number;
  pts: Pt[]; sim: boolean;
}
export interface Box { x: number; y: number; w: number; h: number; rot: number }
export interface Shape extends Box {
  id: string; type: "shape"; kind: ShapeKind; color: string; size: number;
  fill: string | null; dashed: boolean; poly?: [number, number][];
}
export interface TextObj extends Box {
  id: string; type: "text"; text: string; color: string; fontSize: number; bg: string | null;
}
export interface ImageObj extends Box { id: string; type: "image"; asset: string }
export type Obj = Stroke | Shape | TextObj | ImageObj;

export interface Page {
  id: string; width: number; height: number; infinite: boolean;
  paper: Paper; color: string; bg?: string;
  objects: Obj[];
}
export interface Doc { type: "draw-notes"; version: 1; pages: Page[]; assets: Record<string, string> }

export const SIZES: Record<PageSize, [number, number]> = {
  a4: [794, 1123], "a4-landscape": [1123, 794], letter: [816, 1056], wide: [1280, 720], infinite: [1280, 900],
};

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

export function newPage(size: PageSize = "a4", paper: Paper = "ruled", color = "#ffffff"): Page {
  const [width, height] = SIZES[size];
  return { id: uid(), width, height, infinite: size === "infinite", paper, color, objects: [] };
}

export function newDoc(size: PageSize = "a4", paper: Paper = "ruled", color = "#ffffff"): Doc {
  return { type: "draw-notes", version: 1, pages: [newPage(size, paper, color)], assets: {} };
}

/** Throws on anything that is not a readable notebook, so callers never overwrite a file they cannot parse. */
export function parseDoc(raw: string): Doc {
  const d = JSON.parse(raw) as Doc;
  if (!d || d.type !== "draw-notes" || !Array.isArray(d.pages)) throw new Error("Not a Draw Notes file");
  if (d.version !== 1) throw new Error("This file was made by a newer version of Draw Notes");
  for (const p of d.pages) if (!Array.isArray(p.objects)) throw new Error("A page is damaged");
  d.assets ??= {};
  if (!d.pages.length) d.pages.push(newPage());
  return d;
}

/** Serialise, dropping images that no page uses any more. */
export function serializeDoc(d: Doc): string {
  const used = new Set<string>();
  for (const p of d.pages) {
    if (p.bg) used.add(p.bg);
    for (const o of p.objects) if (o.type === "image") used.add(o.asset);
  }
  const assets: Record<string, string> = {};
  for (const k of used) if (d.assets[k]) assets[k] = d.assets[k];
  return JSON.stringify({ ...d, assets });
}
