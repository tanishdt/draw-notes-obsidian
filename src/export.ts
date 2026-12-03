import { Doc, Page } from "./model";
import { drawObject, drawPaper, pageArea } from "./render";

export function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error("Could not read image"));
    i.src = src;
  });
}

export async function pageCanvas(doc: Doc, page: Page, scale = 2): Promise<HTMLCanvasElement> {
  const ids = [page.bg, ...page.objects.map((o) => (o.type === "image" ? o.asset : undefined))].filter((x): x is string => !!x);
  const imgs = new Map<string, HTMLImageElement>();
  await Promise.all(ids.map(async (id) => { if (doc.assets[id]) imgs.set(id, await loadImage(doc.assets[id])); }));
  const a = pageArea(page);
  const k = Math.min(scale, 8000 / Math.max(a.w, a.h));
  const cv = document.createElement("canvas");
  cv.width = Math.ceil(a.w * k); cv.height = Math.ceil(a.h * k);
  const c = cv.getContext("2d")!;
  c.scale(k, k); c.translate(-a.x, -a.y);
  drawPaper(c, page, a, (id) => imgs.get(id) ?? null);
  for (const o of page.objects) drawObject(c, o, (id) => imgs.get(id) ?? null);
  return cv;
}

export function dataUrlBytes(url: string): Uint8Array {
  const bin = atob(url.slice(url.indexOf(",") + 1));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface JpegPage { jpeg: Uint8Array; pxW: number; pxH: number; ptW: number; ptH: number }

/** Minimal PDF writer: one full-page JPEG per page. */
export function buildPdf(pages: JpegPage[]): Uint8Array {
  const enc = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (x: string | Uint8Array) => { const b = typeof x === "string" ? enc.encode(x) : x; chunks.push(b); length += b.length; };
  const obj = (n: number, body: string, stream?: Uint8Array) => {
    offsets[n] = length;
    push(`${n} 0 obj\n${body}\n`);
    if (stream) { push("stream\n"); push(stream); push("\nendstream\n"); }
    push("endobj\n");
  };
  push("%PDF-1.4\n");
  obj(1, "<< /Type /Catalog /Pages 2 0 R >>");
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${3 + i * 3} 0 R`).join(" ")}] >>`);
  pages.forEach((p, i) => {
    const n = 3 + i * 3;
    const content = enc.encode(`q ${p.ptW.toFixed(2)} 0 0 ${p.ptH.toFixed(2)} 0 0 cm /Im0 Do Q`);
    obj(n, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${p.ptW.toFixed(2)} ${p.ptH.toFixed(2)}] /Resources << /XObject << /Im0 ${n + 2} 0 R >> >> /Contents ${n + 1} 0 R >>`);
    obj(n + 1, `<< /Length ${content.length} >>`, content);
    obj(n + 2, `<< /Type /XObject /Subtype /Image /Width ${p.pxW} /Height ${p.pxH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
  });
  const total = 3 + pages.length * 3, xref = length;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let n = 1; n < total; n++) push(`${String(offsets[n]).padStart(10, "0")} 00000 n \n`);
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

export async function docPdf(doc: Doc): Promise<Uint8Array> {
  const pages: JpegPage[] = [];
  for (const p of doc.pages) {
    const cv = await pageCanvas(doc, p, 2), a = pageArea(p);
    pages.push({ jpeg: dataUrlBytes(cv.toDataURL("image/jpeg", 0.92)), pxW: cv.width, pxH: cv.height, ptW: a.w * 0.75, ptH: a.h * 0.75 });
  }
  return buildPdf(pages);
}
