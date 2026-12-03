import { Menu, Notice, TextFileView, WorkspaceLeaf, loadPdfJs, normalizePath, setIcon } from "obsidian";
import type DrawNotesPlugin from "./main";
import { Doc, ImageObj, Obj, Page, PageSize, Paper, PenKind, Pt, Shape, ShapeKind, Stroke, TextObj, newDoc, newPage, parseDoc, serializeDoc, uid, SIZES } from "./model";
import { Rect, XY, bounds, dist, eraseFromStroke, hit, inLasso, isLine, rotate, rotateObj, scaleObj, translate, unionRect } from "./geometry";
import { recognize } from "./recognize";
import { drawObject, drawPaper, pageArea, pageSvg, textHeight, FONT } from "./render";
import { dataUrlBytes, docPdf, loadImage, pageCanvas } from "./export";
import { PALETTE, Tool } from "./settings";

export const VIEW_TYPE = "draw-notes-view";
export const EXT = "drawnote";

const TOOLS: [Tool, string, string, string][] = [
  ["pen", "pen-line", "Ball pen", "p"],
  ["fountain", "pen-tool", "Fountain pen", "f"],
  ["pencil", "pencil", "Pencil", "n"],
  ["highlighter", "highlighter", "Highlighter", "h"],
  ["eraser", "eraser", "Eraser", "e"],
  ["lasso", "lasso", "Lasso select", "l"],
  ["shape", "shapes", "Shapes", "s"],
  ["text", "type", "Text and sticky notes", "t"],
  ["space", "unfold-vertical", "Insert or remove space", "i"],
  ["laser", "wand-2", "Laser pointer", "k"],
  ["hand", "hand", "Pan", "v"],
];

const isPen = (t: Tool): t is PenKind => t === "pen" || t === "fountain" || t === "pencil" || t === "highlighter";

type Action =
  | { kind: "draw"; stroke: Stroke; snapped: Shape | null; ruler: number | null }
  | { kind: "shape"; shape: Shape; start: XY }
  | { kind: "erase"; before: Obj[]; last: XY }
  | { kind: "lasso"; path: XY[] }
  | { kind: "move" | "scale" | "rotate"; start: XY; before: Obj[]; box: Rect; changed: boolean }
  | { kind: "space"; start: number; before: Obj[]; changed: boolean }
  | { kind: "pan"; last: XY }
  | { kind: "ruler"; last: XY; spin: boolean }
  | { kind: "text"; start: XY; end: XY }
  | { kind: "laser" };

interface Snapshot { pages: Page[]; page: number }

let clipboard: { objects: Obj[]; assets: Record<string, string> } | null = null;

export class DrawView extends TextFileView {
  plugin: DrawNotesPlugin;
  doc: Doc = newDoc();
  pageIndex = 0;
  scale = 1; tx = 0; ty = 0;
  selection = new Set<string>();
  private broken: string | null = null;
  private undoStack: Snapshot[] = [];
  private redoStack: Snapshot[] = [];
  private toolbar!: HTMLElement;
  private options!: HTMLElement;
  private stage!: HTMLElement;
  private thumbs!: HTMLElement;
  private footer!: HTMLElement;
  private base!: HTMLCanvasElement;
  private live!: HTMLCanvasElement;
  private action: Action | null = null;
  private pointer: number | null = null;
  private touches = new Map<number, XY>();
  private penSeen = false;
  private spaceDown = false;
  private overrideTool: Tool | null = null;
  private holdTimer = 0;
  private holdAt: XY = [0, 0];
  private cursor: XY | null = null;
  private laser: { p: XY; t: number }[] = [];
  private ruler: { x: number; y: number; angle: number } | null = null;
  private editor: { el: HTMLTextAreaElement; obj: TextObj; isNew: boolean } | null = null;
  private images = new Map<string, HTMLImageElement | null>();
  private frame = 0;
  private needsFit = true;
  private observer: ResizeObserver | null = null;

  constructor(leaf: WorkspaceLeaf, plugin: DrawNotesPlugin) {
    super(leaf);
    this.plugin = plugin;
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return this.file?.basename ?? "Drawing"; }
  getIcon() { return "pen-tool"; }

  get page(): Page { return this.doc.pages[this.pageIndex]; }
  private get s() { return this.plugin.settings; }

  // ---------- file lifecycle ----------

  getViewData(): string {
    // A file that failed to load is written back untouched.
    return this.broken ?? serializeDoc(this.doc);
  }

  setViewData(data: string, clear: boolean) {
    if (clear) this.clear();
    this.editor?.el.remove(); this.editor = null;
    this.action = null; this.pointer = null; this.selection.clear();
    this.broken = null;
    try {
      this.doc = data.trim() ? parseDoc(data) : newDoc(this.s.pageSize, this.s.paper, this.s.paperColor);
    } catch (e) {
      this.broken = data;
      this.doc = newDoc();
      new Notice(`Draw Notes could not open this file: ${(e as Error).message}. It has been left unchanged.`, 10000);
    }
    this.undoStack = []; this.redoStack = [];
    this.pageIndex = Math.min(this.pageIndex, this.doc.pages.length - 1);
    this.contentEl.toggleClass("dn-broken", !!this.broken);
    this.refresh();
  }

  clear() {
    this.doc = newDoc(); this.pageIndex = 0; this.images.clear(); this.needsFit = true;
    this.undoStack = []; this.redoStack = []; this.selection.clear();
  }

  async onOpen() {
    const root = this.contentEl;
    root.empty();
    root.addClass("dn-root");
    root.tabIndex = 0;
    this.toolbar = root.createDiv({ cls: "dn-toolbar" });
    this.options = root.createDiv({ cls: "dn-options" });
    const mid = root.createDiv({ cls: "dn-middle" });
    this.thumbs = mid.createDiv({ cls: "dn-thumbs" });
    this.thumbs.hide();
    this.stage = mid.createDiv({ cls: "dn-stage" });
    this.base = this.stage.createEl("canvas");
    this.live = this.stage.createEl("canvas", { cls: "dn-live" });
    this.footer = root.createDiv({ cls: "dn-footer" });

    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement, type: K, fn: (e: HTMLElementEventMap[K]) => void, opts?: AddEventListenerOptions) =>
      this.registerDomEvent(el, type, fn, opts);
    on(this.live, "pointerdown", (e) => this.down(e));
    on(this.live, "pointermove", (e) => this.move(e));
    on(this.live, "pointerup", (e) => this.up(e));
    on(this.live, "pointercancel", (e) => this.up(e));
    on(this.live, "pointerleave", () => { this.cursor = null; this.redraw(); });
    on(this.live, "dblclick", (e) => {
      const p = this.toPage(this.local(e));
      const t = [...this.page.objects].reverse().find((o): o is TextObj => o.type === "text" && hit(o, p, 2));
      if (t) this.editText(t, false);
    });
    on(this.live, "contextmenu", (e) => { e.preventDefault(); if (!this.penSeen) this.contextMenu(e); });
    on(this.live, "wheel", (e) => this.wheel(e), { passive: false });
    // Stop Obsidian mobile from reading strokes as sidebar swipes.
    for (const t of ["touchstart", "touchmove", "touchend"] as const) on(this.live, t, (e) => { e.stopPropagation(); e.preventDefault(); }, { passive: false });
    on(root, "keydown", (e) => this.key(e));
    on(root, "keyup", (e) => { if (e.key === " ") this.spaceDown = false; });
    on(root, "paste", (e) => void this.onPaste(e));
    on(this.stage, "dragover", (e) => e.preventDefault());
    on(this.stage, "drop", (e) => {
      e.preventDefault();
      const at = this.toPage(this.local(e));
      for (const file of Array.from(e.dataTransfer?.files ?? [])) {
        if (file.type.startsWith("image/")) void this.addImageFile(file, at);
        else if (file.type === "application/pdf") void file.arrayBuffer().then((b) => this.importPdf(b));
      }
    });
    this.observer = new ResizeObserver(() => this.resize());
    this.observer.observe(this.stage);
    this.refresh();
  }

  async onClose() {
    this.observer?.disconnect();
    window.clearTimeout(this.holdTimer);
    cancelAnimationFrame(this.frame);
    this.frame = 0;
  }

  // ---------- history ----------

  private snapshot(): Snapshot {
    // Objects are never mutated in place, so copying the arrays is enough.
    return { pages: this.doc.pages.map((p) => ({ ...p, objects: p.objects.slice() })), page: this.pageIndex };
  }

  checkpoint(snap = this.snapshot()) {
    this.undoStack.push(snap);
    if (this.undoStack.length > 100) this.undoStack.shift();
    this.redoStack = [];
  }

  private changed() {
    if (!this.broken) this.requestSave();
    this.renderFooter();
    this.redraw();
  }

  private restore(from: Snapshot[], to: Snapshot[]) {
    this.commitText();
    const snap = from.pop();
    if (!snap) return;
    to.push(this.snapshot());
    this.doc.pages = snap.pages; this.pageIndex = snap.page;
    const ids = new Set(this.page.objects.map((o) => o.id));
    this.selection = new Set([...this.selection].filter((id) => ids.has(id)));
    this.changed();
    this.renderOptions(); this.renderThumbs();
  }

  undo() { this.restore(this.undoStack, this.redoStack); }
  redo() { this.restore(this.redoStack, this.undoStack); }

  private commit(objects: Obj[]) {
    this.checkpoint();
    this.page.objects = objects;
    this.changed();
    this.renderThumbs();
  }

  // ---------- view transform ----------

  private local(e: MouseEvent): XY {
    const r = this.live.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  private toPage(p: XY): XY { return [(p[0] - this.tx) / this.scale, (p[1] - this.ty) / this.scale]; }

  private resize() {
    const w = this.stage.clientWidth, h = this.stage.clientHeight, d = window.devicePixelRatio || 1;
    if (!w || !h) return;
    for (const c of [this.base, this.live]) {
      c.width = Math.round(w * d); c.height = Math.round(h * d);
      c.style.width = `${w}px`; c.style.height = `${h}px`;
    }
    if (this.needsFit) this.fit(); else this.redraw();
  }

  fit() {
    const w = this.stage?.clientWidth, h = this.stage?.clientHeight;
    if (!w || !h) { this.needsFit = true; return; }
    this.needsFit = false;
    const a = pageArea(this.page);
    this.scale = this.page.infinite && !this.page.objects.length ? 1 : Math.min(1.6, Math.max(0.1, (w - 32) / a.w));
    this.tx = (w - a.w * this.scale) / 2 - a.x * this.scale;
    this.ty = Math.max(16, (h - a.h * this.scale) / 2) - a.y * this.scale;
    this.redraw(); this.renderFooter();
  }

  zoom(factor: number, at?: XY) {
    const c = at ?? [this.stage.clientWidth / 2, this.stage.clientHeight / 2];
    const next = Math.min(8, Math.max(0.1, this.scale * factor)), k = next / this.scale;
    this.tx = c[0] - (c[0] - this.tx) * k; this.ty = c[1] - (c[1] - this.ty) * k;
    this.scale = next;
    this.placeEditor(); this.redraw(); this.renderFooter();
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    if (this.ruler && this.onRuler(this.local(e))) { this.ruler.angle += Math.sign(e.deltaY) * (Math.PI / 180) * (e.shiftKey ? 15 : 3); this.redraw(); return; }
    if (e.ctrlKey || e.metaKey) this.zoom(Math.exp(-e.deltaY * 0.005), this.local(e));
    else {
      this.tx -= e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
      this.ty -= e.shiftKey && !e.deltaX ? 0 : e.deltaY;
      this.placeEditor(); this.redraw();
    }
  }

  // ---------- drawing the screen ----------

  private image = (id: string): HTMLImageElement | null => {
    const got = this.images.get(id);
    if (got !== undefined) return got;
    this.images.set(id, null);
    if (this.doc.assets[id]) void loadImage(this.doc.assets[id]).then((i) => { this.images.set(id, i); this.redraw(); this.renderThumbs(); }, () => {});
    return null;
  };

  redraw() {
    if (this.frame || !this.base) return;
    this.frame = requestAnimationFrame(() => { this.frame = 0; this.paint(); });
  }

  private paint() {
    const d = window.devicePixelRatio || 1, w = this.base.width / d, h = this.base.height / d;
    const c = this.base.getContext("2d")!, l = this.live.getContext("2d")!;
    for (const x of [c, l]) { x.setTransform(1, 0, 0, 1, 0, 0); x.clearRect(0, 0, this.base.width, this.base.height); x.setTransform(d, 0, 0, d, 0, 0); }
    const page = this.page;
    const visible: Rect = { x: -this.tx / this.scale, y: -this.ty / this.scale, w: w / this.scale, h: h / this.scale };
    c.save();
    c.translate(this.tx, this.ty); c.scale(this.scale, this.scale);
    const paper = page.infinite ? visible : { x: 0, y: 0, w: page.width, h: page.height };
    if (!page.infinite) { c.save(); c.shadowColor = "rgba(0,0,0,.28)"; c.shadowBlur = 14; c.fillStyle = page.color; c.fillRect(0, 0, page.width, page.height); c.restore(); }
    c.beginPath(); c.rect(paper.x, paper.y, paper.w, paper.h); c.clip();
    drawPaper(c, page, paper, this.image);
    for (const o of page.objects) if (o.id !== this.editor?.obj.id) drawObject(c, o, this.image);
    c.restore();

    l.save();
    l.translate(this.tx, this.ty); l.scale(this.scale, this.scale);
    const a = this.action, px = 1 / this.scale;
    if (a?.kind === "draw") drawObject(l, a.snapped ?? a.stroke, this.image, false);
    if (a?.kind === "shape") drawObject(l, a.shape, this.image);
    if (a?.kind === "lasso" || a?.kind === "text") {
      l.strokeStyle = "#3b82f6"; l.lineWidth = 1.5 * px; l.setLineDash([6 * px, 4 * px]);
      l.beginPath();
      if (a.kind === "text") l.rect(a.start[0], a.start[1], a.end[0] - a.start[0], a.end[1] - a.start[1]);
      else a.path.forEach((p, i) => (i ? l.lineTo(p[0], p[1]) : l.moveTo(p[0], p[1])));
      l.stroke(); l.setLineDash([]);
    }
    const box = this.selectionBox();
    if (box) {
      l.strokeStyle = "#3b82f6"; l.lineWidth = 1.5 * px; l.setLineDash([6 * px, 4 * px]);
      l.strokeRect(box.x, box.y, box.w, box.h); l.setLineDash([]);
      const [sh, rh] = this.handles(box);
      l.beginPath(); l.moveTo(box.x + box.w / 2, box.y); l.lineTo(rh[0], rh[1]); l.stroke();
      for (const p of [sh, rh]) { l.beginPath(); l.arc(p[0], p[1], 7 * px, 0, Math.PI * 2); l.fillStyle = "#fff"; l.fill(); l.stroke(); }
    }
    if (this.cursor && this.activeTool() === "eraser") {
      l.beginPath(); l.arc(this.cursor[0], this.cursor[1], this.s.eraserSize * px, 0, Math.PI * 2);
      l.strokeStyle = "rgba(120,120,120,.9)"; l.lineWidth = px; l.stroke();
    }
    l.restore();

    if (this.ruler) {
      l.save();
      l.translate(this.ruler.x * this.scale + this.tx, this.ruler.y * this.scale + this.ty); l.rotate(this.ruler.angle);
      l.fillStyle = "rgba(160,170,190,.4)"; l.strokeStyle = "rgba(80,90,110,.8)";
      l.fillRect(-300, -30, 600, 60); l.strokeRect(-300, -30, 600, 60);
      l.beginPath();
      for (let x = -290; x <= 290; x += 10) { l.moveTo(x, -30); l.lineTo(x, x % 50 ? -23 : -16); }
      l.stroke();
      l.fillStyle = "#334155"; l.font = `13px ${FONT}`; l.textAlign = "center";
      const deg = ((Math.round((this.ruler.angle * 180) / Math.PI) % 180) + 180) % 180;
      l.fillText(`${deg}°`, 0, 8);
      l.beginPath(); l.arc(275, 0, 10, 0, Math.PI * 2); l.stroke();
      l.restore();
    }

    const now = performance.now();
    this.laser = this.laser.filter((q) => now - q.t < 900);
    if (this.laser.length) {
      l.lineCap = "round";
      for (let i = 1; i < this.laser.length; i++) {
        const a0 = this.laser[i - 1].p, a1 = this.laser[i].p;
        l.strokeStyle = `rgba(239,40,40,${1 - (now - this.laser[i].t) / 900})`; l.lineWidth = 5;
        l.beginPath(); l.moveTo(a0[0] * this.scale + this.tx, a0[1] * this.scale + this.ty); l.lineTo(a1[0] * this.scale + this.tx, a1[1] * this.scale + this.ty); l.stroke();
      }
      this.redraw();
    }
  }

  // ---------- selection ----------

  private selected(): Obj[] { return this.page.objects.filter((o) => this.selection.has(o.id)); }
  private selectionBox(): Rect | null { return this.selection.size ? unionRect(this.selected().map(bounds)) : null; }
  private handles(b: Rect): [XY, XY] { return [[b.x + b.w, b.y + b.h], [b.x + b.w / 2, b.y - 28 / this.scale]]; }

  deleteSelection() {
    if (!this.selection.size) return;
    this.commit(this.page.objects.filter((o) => !this.selection.has(o.id)));
    this.selection.clear(); this.renderOptions();
  }

  copy() {
    const objects = this.selected();
    if (!objects.length) return;
    const assets: Record<string, string> = {};
    for (const o of objects) if (o.type === "image") assets[o.asset] = this.doc.assets[o.asset];
    clipboard = { objects, assets };
    new Notice(`Copied ${objects.length} item${objects.length > 1 ? "s" : ""}`);
  }

  private addCopies(objects: Obj[], offset: number) {
    const copies = objects.map((o) => ({ ...translate(o, offset, offset), id: uid() }));
    this.commit([...this.page.objects, ...copies]);
    this.selection = new Set(copies.map((o) => o.id));
    this.setTool("lasso", true);
  }

  paste() {
    if (!clipboard) return;
    Object.assign(this.doc.assets, clipboard.assets);
    this.addCopies(clipboard.objects, 24);
  }

  duplicate() { if (this.selection.size) this.addCopies(this.selected(), 24); }

  private mapSelection(fn: (o: Obj) => Obj) {
    this.commit(this.page.objects.map((o) => (this.selection.has(o.id) ? fn(o) : o)));
  }

  private reorder(front: boolean) {
    const sel = this.selected(), rest = this.page.objects.filter((o) => !this.selection.has(o.id));
    this.commit(front ? [...rest, ...sel] : [...sel, ...rest]);
  }

  private contextMenu(e: MouseEvent) {
    const m = new Menu();
    const add = (title: string, icon: string, fn: () => void) => m.addItem((i) => i.setTitle(title).setIcon(icon).onClick(fn));
    if (this.selection.size) {
      add("Copy", "copy", () => this.copy());
      add("Cut", "scissors", () => { this.copy(); this.deleteSelection(); });
      add("Duplicate", "copy-plus", () => this.duplicate());
      add("Bring to front", "arrow-up-to-line", () => this.reorder(true));
      add("Send to back", "arrow-down-to-line", () => this.reorder(false));
      add("Delete", "trash-2", () => this.deleteSelection());
    }
    if (clipboard) add("Paste", "clipboard-paste", () => this.paste());
    add("Select all", "box-select", () => this.selectAll());
    m.showAtMouseEvent(e);
  }

  selectAll() {
    this.setTool("lasso");
    this.selection = new Set(this.page.objects.map((o) => o.id));
    this.renderOptions(); this.redraw();
  }

  // ---------- pointer input ----------

  private activeTool(): Tool { return this.spaceDown ? "hand" : this.overrideTool ?? this.s.tool; }

  private onRuler(screen: XY): boolean {
    if (!this.ruler) return false;
    const q = rotate(screen, [this.ruler.x * this.scale + this.tx, this.ruler.y * this.scale + this.ty], -this.ruler.angle);
    return Math.abs(q[0] - this.ruler.x * this.scale - this.tx) < 300 && Math.abs(q[1] - this.ruler.y * this.scale - this.ty) < 30;
  }

  /** If a stroke starts beside a ruler edge, returns that edge's offset from the ruler centre line. */
  private rulerEdge(p: XY): number | null {
    if (!this.ruler) return null;
    const q = rotate(p, [this.ruler.x, this.ruler.y], -this.ruler.angle);
    const along = (q[0] - this.ruler.x) * this.scale, off = (q[1] - this.ruler.y) * this.scale;
    return Math.abs(along) < 320 && Math.abs(off) > 28 && Math.abs(off) < 56 ? Math.sign(off) * 32 : null;
  }

  private alongRuler(p: XY, edge: number): XY {
    const r = this.ruler!, c: XY = [r.x, r.y];
    const q = rotate(p, c, -r.angle);
    return rotate([q[0], r.y + edge / this.scale], c, r.angle);
  }

  private down(e: PointerEvent) {
    if (this.broken) return;
    e.preventDefault();
    this.contentEl.focus({ preventScroll: true });
    const sp = this.local(e);
    if (e.pointerType === "pen") {
      this.penSeen = true;
      // A palm may have landed first, so the pen takes over.
      if (this.pointer !== null && this.touches.has(this.pointer)) this.cancel();
    }
    if (e.pointerType === "touch") {
      if (this.pointer !== null && !this.touches.has(this.pointer)) return; // pen or mouse busy
      this.touches.set(e.pointerId, sp);
      if (this.touches.size > 1) { this.cancel(); return; }
    }
    if (this.pointer !== null) return;
    this.commitText();
    this.live.setPointerCapture?.(e.pointerId);
    this.pointer = e.pointerId;

    this.overrideTool = null;
    if (e.pointerType === "pen") {
      if (e.button === 5 || e.buttons & 32) this.overrideTool = "eraser";
      else if (e.button === 2 || e.buttons & 2) this.overrideTool = "lasso";
    }
    let tool = this.activeTool();
    const finger = e.pointerType === "touch" && (this.s.fingerDraw === "never" || (this.s.fingerDraw === "auto" && this.penSeen));
    if (e.button === 1 || finger) tool = "hand";
    else if (e.button === 2 && e.pointerType === "mouse") { this.pointer = null; return; }

    const p = this.toPage(sp);
    if (tool !== "hand" && this.onRuler(sp)) {
      const q = rotate(sp, [this.ruler!.x * this.scale + this.tx, this.ruler!.y * this.scale + this.ty], -this.ruler!.angle);
      this.action = { kind: "ruler", last: sp, spin: q[0] - this.ruler!.x * this.scale - this.tx > 255 };
      return;
    }

    const box = this.selectionBox();
    if (box && tool !== "hand") {
      const [sh, rh] = this.handles(box), r = 16 / this.scale;
      const kind = dist(p, sh) < r ? "scale" : dist(p, rh) < r ? "rotate"
        : tool === "lasso" && p[0] >= box.x && p[0] <= box.x + box.w && p[1] >= box.y && p[1] <= box.y + box.h ? "move" : null;
      if (kind) { this.action = { kind, start: p, before: this.page.objects, box, changed: false }; return; }
      this.selection.clear(); this.renderOptions();
    }

    if (isPen(tool)) {
      const ruler = this.rulerEdge(p);
      const q = ruler === null ? p : this.alongRuler(p, ruler);
      const real = e.pointerType === "pen";
      this.action = {
        kind: "draw", snapped: null, ruler,
        stroke: { id: uid(), type: "stroke", tool, color: this.s.colors[tool], size: this.s.sizes[tool], sim: !real, pts: [[q[0], q[1], real ? e.pressure || 0.5 : 0.5]] },
      };
      this.armHold(sp);
    } else if (tool === "eraser") {
      this.action = { kind: "erase", before: this.page.objects, last: p };
      this.cursor = p; this.erase(p, p);
    } else if (tool === "lasso") {
      this.action = { kind: "lasso", path: [p] };
    } else if (tool === "shape") {
      this.action = {
        kind: "shape", start: p,
        shape: { id: uid(), type: "shape", kind: this.s.shape, x: p[0], y: p[1], w: 0, h: 0, rot: 0, color: this.s.colors.shape, size: this.s.sizes.shape, fill: this.s.fill ? this.s.colors.shape : null, dashed: this.s.dashed },
      };
    } else if (tool === "text") {
      this.action = { kind: "text", start: p, end: p };
    } else if (tool === "space") {
      this.action = { kind: "space", start: p[1], before: this.page.objects, changed: false };
    } else if (tool === "laser") {
      this.action = { kind: "laser" };
      this.laser.push({ p, t: performance.now() });
    } else this.action = { kind: "pan", last: sp };
    this.redraw();
  }

  private move(e: PointerEvent) {
    const sp = this.local(e);
    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      if (this.touches.size > 1) { this.pinch(e.pointerId, sp); return; }
      this.touches.set(e.pointerId, sp);
    }
    const p = this.toPage(sp);
    this.cursor = p;
    const a = this.action;
    if (!a || e.pointerId !== this.pointer) { if (this.activeTool() === "eraser") this.redraw(); return; }
    e.preventDefault();

    if (a.kind === "draw") {
      if (a.snapped) {
        // Once snapped to a line, dragging still adjusts its end.
        if (isLine(a.snapped)) a.snapped = { ...a.snapped, w: p[0] - a.snapped.x, h: p[1] - a.snapped.y };
      } else {
        const events = e.getCoalescedEvents?.() ?? [];
        for (const ev of events.length ? events : [e]) {
          let q = this.toPage(this.local(ev));
          if (a.ruler !== null) q = this.alongRuler(q, a.ruler);
          a.stroke.pts.push([q[0], q[1], a.stroke.sim ? 0.5 : ev.pressure || 0.5] as Pt);
        }
        if (dist(sp, this.holdAt) > 5) this.armHold(sp);
      }
    } else if (a.kind === "erase") {
      const events = e.getCoalescedEvents?.() ?? [];
      for (const ev of events.length ? events : [e]) { const q = this.toPage(this.local(ev)); this.erase(a.last, q); a.last = q; }
    } else if (a.kind === "lasso") a.path.push(p);
    else if (a.kind === "shape") {
      let w = p[0] - a.start[0], h = p[1] - a.start[1], x = a.start[0], y = a.start[1];
      if (e.shiftKey) {
        if (isLine(a.shape)) { const ang = Math.round(Math.atan2(h, w) / (Math.PI / 12)) * (Math.PI / 12), len = Math.hypot(w, h); w = Math.cos(ang) * len; h = Math.sin(ang) * len; }
        else { const m = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * m; h = Math.sign(h || 1) * m; }
      }
      if (!isLine(a.shape)) { x = Math.min(x, x + w); y = Math.min(y, y + h); w = Math.abs(w); h = Math.abs(h); }
      a.shape = { ...a.shape, x, y, w, h };
    } else if (a.kind === "move") {
      const dx = p[0] - a.start[0], dy = p[1] - a.start[1];
      a.changed = true;
      this.page.objects = a.before.map((o) => (this.selection.has(o.id) ? translate(o, dx, dy) : o));
    } else if (a.kind === "scale") {
      const anchor: XY = [a.box.x, a.box.y];
      let sx = Math.max(0.05, (p[0] - anchor[0]) / Math.max(1, a.box.w)), sy = Math.max(0.05, (p[1] - anchor[1]) / Math.max(1, a.box.h));
      if (!e.shiftKey) sx = sy = Math.max(0.05, dist(p, anchor) / Math.max(1, Math.hypot(a.box.w, a.box.h)));
      a.changed = true;
      this.page.objects = a.before.map((o) => (this.selection.has(o.id) ? scaleObj(o, anchor, sx, sy) : o));
    } else if (a.kind === "rotate") {
      const c: XY = [a.box.x + a.box.w / 2, a.box.y + a.box.h / 2];
      let ang = Math.atan2(p[1] - c[1], p[0] - c[0]) - Math.atan2(a.start[1] - c[1], a.start[0] - c[0]);
      if (e.shiftKey) ang = Math.round(ang / (Math.PI / 12)) * (Math.PI / 12);
      a.changed = true;
      this.page.objects = a.before.map((o) => (this.selection.has(o.id) ? rotateObj(o, c, ang) : o));
    } else if (a.kind === "space") {
      const dy = p[1] - a.start;
      a.changed = true;
      this.page.objects = a.before.map((o) => (bounds(o).y >= a.start ? translate(o, 0, dy) : o));
    } else if (a.kind === "pan") {
      this.tx += sp[0] - a.last[0]; this.ty += sp[1] - a.last[1]; a.last = sp;
    } else if (a.kind === "ruler") {
      const r = this.ruler!;
      if (a.spin) r.angle = Math.atan2(sp[1] - r.y * this.scale - this.ty, sp[0] - r.x * this.scale - this.tx);
      else { r.x += (sp[0] - a.last[0]) / this.scale; r.y += (sp[1] - a.last[1]) / this.scale; }
      a.last = sp;
    } else if (a.kind === "text") a.end = p;
    else if (a.kind === "laser") this.laser.push({ p, t: performance.now() });
    this.redraw();
  }

  private pinch(id: number, sp: XY) {
    const ids = [...this.touches.keys()].slice(0, 2);
    if (!ids.includes(id)) { this.touches.set(id, sp); return; }
    const before = ids.map((i) => this.touches.get(i)!);
    this.touches.set(id, sp);
    const after = ids.map((i) => this.touches.get(i)!);
    const mid = (v: XY[]): XY => [(v[0][0] + v[1][0]) / 2, (v[0][1] + v[1][1]) / 2];
    const m0 = mid(before), m1 = mid(after), d0 = dist(before[0], before[1]);
    this.tx += m1[0] - m0[0]; this.ty += m1[1] - m0[1];
    if (d0 > 10) this.zoom(dist(after[0], after[1]) / d0, m1); else this.redraw();
  }

  private up(e: PointerEvent) {
    this.touches.delete(e.pointerId);
    if (e.pointerId !== this.pointer) return;
    if (e.type === "pointercancel") { this.cancel(); return; }
    window.clearTimeout(this.holdTimer);
    const a = this.action;
    this.action = null; this.pointer = null;
    this.overrideTool = null;
    if (!a) return;

    if (a.kind === "draw") this.commit([...this.page.objects, a.snapped ?? a.stroke]);
    else if (a.kind === "shape") {
      if (Math.hypot(a.shape.w, a.shape.h) > 4) this.commit([...this.page.objects, a.shape]);
    } else if (a.kind === "erase") {
      if (this.page.objects !== a.before) this.finishLiveEdit(a.before);
    } else if (a.kind === "move" || a.kind === "scale" || a.kind === "rotate" || a.kind === "space") {
      if (a.changed) this.finishLiveEdit(a.before);
    } else if (a.kind === "lasso") {
      const r = unionRect(a.path.map((p) => ({ x: p[0], y: p[1], w: 0, h: 0 })))!;
      if (Math.max(r.w, r.h) * this.scale < 6) {
        const top = [...this.page.objects].reverse().find((o) => hit(o, a.path[0], 6 / this.scale));
        this.selection = new Set(top ? [top.id] : []);
      } else this.selection = new Set(this.page.objects.filter((o) => inLasso(o, a.path)).map((o) => o.id));
      this.renderOptions();
    } else if (a.kind === "text") {
      const existing = [...this.page.objects].reverse().find((o): o is TextObj => o.type === "text" && hit(o, a.start, 2));
      if (existing) this.editText(existing, false);
      else {
        const dragged = Math.abs(a.end[0] - a.start[0]) * this.scale > 30;
        const w = dragged ? Math.abs(a.end[0] - a.start[0]) : this.s.sticky ? 200 : 260;
        const obj: TextObj = {
          id: uid(), type: "text", x: dragged ? Math.min(a.start[0], a.end[0]) : a.start[0], y: a.start[1], w, h: this.s.sticky ? 140 : this.s.sizes.text * 1.35 + 12, rot: 0, text: "",
          color: this.s.sticky ? "#1b1b1f" : this.s.colors.text, fontSize: this.s.sizes.text, bg: this.s.sticky ? "#fef08a" : null,
        };
        this.editText(obj, true);
      }
    }
    this.redraw();
  }

  /** Records history for an edit that was previewed directly on the page. */
  private finishLiveEdit(before: Obj[]) {
    const after = this.page.objects;
    this.page.objects = before;
    this.commit(after);
  }

  private cancel() {
    window.clearTimeout(this.holdTimer);
    const a = this.action;
    if (a && "before" in a) this.page.objects = a.before;
    this.action = null; this.pointer = null; this.overrideTool = null;
    this.redraw();
  }

  private armHold(at: XY) {
    window.clearTimeout(this.holdTimer);
    this.holdAt = at;
    if (!this.s.holdShape) return;
    this.holdTimer = window.setTimeout(() => {
      const a = this.action;
      if (a?.kind !== "draw" || a.snapped || a.stroke.tool === "highlighter" || a.ruler !== null) return;
      a.snapped = recognize(a.stroke.pts, a.stroke.color, Math.max(1, a.stroke.size * 0.7));
      if (a.snapped) this.redraw();
    }, 550);
  }

  private erase(from: XY, to: XY) {
    const r = this.s.eraserSize / this.scale, n = Math.max(1, Math.ceil(dist(from, to) / Math.max(1, r / 2)));
    for (let i = 1; i <= n; i++) {
      const p: XY = [from[0] + ((to[0] - from[0]) * i) / n, from[1] + ((to[1] - from[1]) * i) / n];
      let touched = false;
      const next: Obj[] = [];
      for (const o of this.page.objects) {
        if (this.s.eraser === "partial" && o.type === "stroke") {
          const parts = eraseFromStroke(o, p, r);
          if (parts) { touched = true; next.push(...parts); continue; }
        } else if (o.type !== "image" && hit(o, p, r)) { touched = true; continue; }
        next.push(o);
      }
      if (touched) this.page.objects = next;
    }
    this.redraw();
  }

  // ---------- text ----------

  private editText(obj: TextObj, isNew: boolean) {
    this.commitText();
    const el = this.stage.createEl("textarea", { cls: "dn-text" });
    el.value = obj.text;
    el.placeholder = "Type here";
    this.editor = { el, obj, isNew };
    this.placeEditor();
    el.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) this.commitText(); });
    el.addEventListener("paste", (e) => e.stopPropagation());
    el.addEventListener("blur", () => this.commitText());
    window.setTimeout(() => el.focus(), 0);
    this.redraw();
  }

  private placeEditor() {
    if (!this.editor) return;
    const { el, obj } = this.editor, st = el.style;
    st.left = `${obj.x * this.scale + this.tx}px`; st.top = `${obj.y * this.scale + this.ty}px`;
    st.width = `${obj.w * this.scale}px`; st.height = `${Math.max(obj.h, obj.fontSize * 4) * this.scale}px`;
    st.fontSize = `${obj.fontSize * this.scale}px`; st.padding = `${6 * this.scale}px`;
    st.color = obj.color; st.background = obj.bg ?? "transparent";
    st.transform = obj.rot ? `rotate(${obj.rot}rad)` : "";
  }

  commitText() {
    const ed = this.editor;
    if (!ed) return;
    this.editor = null;
    const hadFocus = document.activeElement === ed.el;
    const text = ed.el.value.replace(/\s+$/, "");
    ed.el.remove();
    if (hadFocus) this.contentEl.focus({ preventScroll: true });
    const next: TextObj = { ...ed.obj, text };
    next.h = ed.obj.bg ? Math.max(ed.obj.h, textHeight(next)) : textHeight(next);
    if (ed.isNew) { if (text) this.commit([...this.page.objects, next]); }
    else if (text !== ed.obj.text) this.commit(text ? this.page.objects.map((o) => (o.id === next.id ? next : o)) : this.page.objects.filter((o) => o.id !== next.id));
    this.redraw();
  }

  // ---------- keyboard and clipboard ----------

  private key(e: KeyboardEvent) {
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
    let used = true;
    if (mod && k === "z") e.shiftKey ? this.redo() : this.undo();
    else if (mod && k === "y") this.redo();
    else if (mod && k === "c") this.copy();
    else if (mod && k === "x") { this.copy(); this.deleteSelection(); }
    else if (mod && k === "v") { used = false; } // handled by the paste event
    else if (mod && k === "d") this.duplicate();
    else if (mod && k === "a") this.selectAll();
    else if (mod) used = false;
    else if (k === "delete" || k === "backspace") this.deleteSelection();
    else if (k === "escape") { this.selection.clear(); this.renderOptions(); this.redraw(); }
    else if (k === " ") this.spaceDown = true;
    else if (k === "pagedown") this.goTo(this.pageIndex + 1);
    else if (k === "pageup") this.goTo(this.pageIndex - 1);
    else if (k === "r") this.toggleRuler();
    else if (k.startsWith("arrow") && this.selection.size) {
      const d = e.shiftKey ? 10 : 1;
      this.mapSelection((o) => translate(o, k === "arrowleft" ? -d : k === "arrowright" ? d : 0, k === "arrowup" ? -d : k === "arrowdown" ? d : 0));
    } else {
      const t = TOOLS.find((x) => x[3] === k);
      if (t) this.setTool(t[0]); else used = false;
    }
    if (used) { e.preventDefault(); e.stopPropagation(); }
  }

  private async onPaste(e: ClipboardEvent) {
    if (e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement) return;
    e.preventDefault();
    const img = Array.from(e.clipboardData?.files ?? []).find((x) => x.type.startsWith("image/"));
    if (img) { await this.addImageFile(img); return; }
    if (clipboard) { this.paste(); return; }
    const text = e.clipboardData?.getData("text/plain")?.trim();
    if (text) {
      const at = this.centre();
      const obj: TextObj = { id: uid(), type: "text", x: at[0] - 180, y: at[1] - 20, w: 360, h: 0, rot: 0, text, color: this.s.colors.text, fontSize: this.s.sizes.text, bg: null };
      obj.h = textHeight(obj);
      this.commit([...this.page.objects, obj]);
    }
  }

  private centre(): XY { return this.toPage([this.stage.clientWidth / 2, this.stage.clientHeight / 2]); }

  async addImageFile(file: Blob, at = this.centre()) {
    try {
      const url = await new Promise<string>((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result as string); r.onerror = () => rej(r.error); r.readAsDataURL(file); });
      const img = await loadImage(url);
      // Large photos are downscaled so the notebook file stays small.
      const k = Math.min(1, 1600 / Math.max(img.width, img.height));
      let data = url;
      if (k < 1) {
        const cv = document.createElement("canvas");
        cv.width = Math.round(img.width * k); cv.height = Math.round(img.height * k);
        cv.getContext("2d")!.drawImage(img, 0, 0, cv.width, cv.height);
        data = cv.toDataURL(file.type === "image/jpeg" ? "image/jpeg" : "image/png", 0.9);
      }
      const asset = uid();
      this.doc.assets[asset] = data;
      const fit = Math.min(1, (this.page.width * 0.7) / img.width, (this.page.height * 0.7) / img.height);
      const w = img.width * fit, h = img.height * fit;
      const obj: ImageObj = { id: uid(), type: "image", asset, x: at[0] - w / 2, y: at[1] - h / 2, w, h, rot: 0 };
      this.commit([...this.page.objects, obj]);
      this.setTool("lasso", true);
      this.selection = new Set([obj.id]);
      this.renderOptions(); this.redraw();
    } catch (e) {
      new Notice(`Could not add the image: ${(e as Error).message}`);
    }
  }

  private pickFile(accept: string, fn: (f: File) => void) {
    const input = document.createElement("input");
    input.type = "file"; input.accept = accept;
    input.onchange = () => { const f = input.files?.[0]; if (f) fn(f); };
    input.click();
  }

  async importPdf(data: ArrayBuffer) {
    if (this.broken) return;
    const notice = new Notice("Importing PDF...", 0);
    try {
      const pdfjs = await loadPdfJs();
      const pdf = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
      const pages: Page[] = [];
      for (let i = 1; i <= pdf.numPages; i++) {
        notice.setMessage(`Importing PDF page ${i} of ${pdf.numPages}...`);
        const src = await pdf.getPage(i);
        const one = src.getViewport({ scale: 1 }), view = src.getViewport({ scale: Math.min(2.2, 2200 / Math.max(one.width, one.height)) });
        const cv = document.createElement("canvas");
        cv.width = Math.ceil(view.width); cv.height = Math.ceil(view.height);
        await src.render({ canvasContext: cv.getContext("2d")!, viewport: view }).promise;
        const asset = uid();
        this.doc.assets[asset] = cv.toDataURL("image/jpeg", 0.85);
        pages.push({ id: uid(), width: (one.width * 4) / 3, height: (one.height * 4) / 3, infinite: false, paper: "blank", color: "#ffffff", bg: asset, objects: [] });
      }
      this.commitText();
      this.checkpoint();
      const only = this.doc.pages.length === 1 && !this.page.objects.length && !this.page.bg;
      const at = only ? 0 : this.pageIndex + 1;
      this.doc.pages.splice(at, only ? 1 : 0, ...pages);
      this.pageIndex = at;
      this.selection.clear(); this.changed(); this.fit(); this.renderThumbs();
    } catch (e) {
      new Notice(`Could not import the PDF: ${(e as Error).message}`);
    } finally {
      notice.hide();
    }
  }

  // ---------- pages ----------

  goTo(i: number) {
    if (i < 0 || i >= this.doc.pages.length || i === this.pageIndex) return;
    this.commitText();
    this.pageIndex = i; this.selection.clear();
    this.fit(); this.renderOptions(); this.renderThumbs();
  }

  private editPages(fn: () => void) {
    this.commitText();
    this.checkpoint(); fn();
    this.selection.clear(); this.changed(); this.fit(); this.renderThumbs(); this.renderOptions();
  }

  addPage() {
    this.editPages(() => {
      const cur = this.page;
      const p: Page = cur.bg ? newPage(this.s.pageSize, this.s.paper, this.s.paperColor)
        : { id: uid(), width: cur.width, height: cur.height, infinite: cur.infinite, paper: cur.paper, color: cur.color, objects: [] };
      this.doc.pages.splice(++this.pageIndex, 0, p);
    });
  }

  private pageMenu(e: MouseEvent) {
    const m = new Menu();
    const add = (title: string, icon: string, fn: () => void, checked?: boolean) => m.addItem((i) => { i.setTitle(title).setIcon(icon).onClick(fn); if (checked !== undefined) i.setChecked(checked); });
    const set = (patch: Partial<Page>) => this.editPages(() => { this.doc.pages[this.pageIndex] = { ...this.page, ...patch }; });
    for (const p of ["blank", "ruled", "grid", "dotted", "cornell", "music"] as Paper[]) add(`Paper: ${p}`, "file", () => set({ paper: p }), this.page.paper === p);
    m.addSeparator();
    for (const [name, color] of [["White", "#ffffff"], ["Cream", "#fbf5e6"], ["Dark", "#1e1f24"], ["Black", "#000000"]]) add(`Colour: ${name}`, "palette", () => set({ color }), this.page.color === color);
    if (!this.page.bg) {
      m.addSeparator();
      for (const k of Object.keys(SIZES) as PageSize[]) {
        const [width, height] = SIZES[k], infinite = k === "infinite";
        add(`Size: ${k}`, "ruler", () => set({ width, height, infinite }), this.page.infinite === infinite && (infinite || (this.page.width === width && this.page.height === height)));
      }
    }
    m.addSeparator();
    add("Duplicate page", "copy-plus", () => this.editPages(() => {
      const c: Page = { ...this.page, id: uid(), objects: this.page.objects.map((o) => ({ ...o, id: uid() })) };
      this.doc.pages.splice(++this.pageIndex, 0, c);
    }));
    const swap = (d: number) => this.editPages(() => { const i = this.pageIndex, ps = this.doc.pages; [ps[i], ps[i + d]] = [ps[i + d], ps[i]]; this.pageIndex = i + d; });
    if (this.pageIndex > 0) add("Move page up", "arrow-up", () => swap(-1));
    if (this.pageIndex < this.doc.pages.length - 1) add("Move page down", "arrow-down", () => swap(1));
    add("Clear page", "eraser", () => this.commit([]));
    if (this.doc.pages.length > 1) add("Delete page", "trash-2", () => this.editPages(() => { this.doc.pages.splice(this.pageIndex, 1); this.pageIndex = Math.min(this.pageIndex, this.doc.pages.length - 1); }));
    m.showAtMouseEvent(e);
  }

  // ---------- export ----------

  private async writeExport(suffix: string, ext: string, data: Uint8Array | string) {
    const dir = this.file?.parent?.path ?? "", stem = `${this.file?.basename ?? "Drawing"}${suffix}`;
    let path = "", n = 0;
    do { path = normalizePath(`${dir}/${stem}${n ? ` ${n}` : ""}.${ext}`); n++; } while (this.app.vault.getAbstractFileByPath(path));
    if (typeof data === "string") await this.app.vault.create(path, data);
    else await this.app.vault.createBinary(path, data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
    new Notice(`Exported ${path}`);
  }

  async exportAs(kind: "png" | "svg" | "pdf") {
    this.commitText();
    try {
      const suffix = this.doc.pages.length > 1 ? ` p${this.pageIndex + 1}` : "";
      if (kind === "svg") await this.writeExport(suffix, "svg", pageSvg(this.doc, this.page));
      else if (kind === "png") await this.writeExport(suffix, "png", dataUrlBytes((await pageCanvas(this.doc, this.page)).toDataURL("image/png")));
      else await this.writeExport("", "pdf", await docPdf(this.doc));
    } catch (e) {
      new Notice(`Export failed: ${(e as Error).message}`);
    }
  }

  private moreMenu(e: MouseEvent) {
    const m = new Menu();
    const add = (title: string, icon: string, fn: () => void) => m.addItem((i) => i.setTitle(title).setIcon(icon).onClick(fn));
    add("Import PDF to annotate", "file-input", () => this.pickFile("application/pdf", (f) => void f.arrayBuffer().then((b) => this.importPdf(b))));
    m.addSeparator();
    add("Export page as PNG", "image", () => void this.exportAs("png"));
    add("Export page as SVG", "file-code", () => void this.exportAs("svg"));
    add("Export notebook as PDF", "file-text", () => void this.exportAs("pdf"));
    add("Copy embed code", "link", () => void navigator.clipboard.writeText("```draw-notes\n" + (this.file?.path ?? "") + "\n```").then(() => new Notice("Embed code copied. Paste it into a note.")));
    m.showAtMouseEvent(e);
  }

  // ---------- toolbar ----------

  setTool(t: Tool, keepSelection = false) {
    this.commitText();
    this.s.tool = t;
    if (t !== "lasso" && !keepSelection) this.selection.clear();
    void this.plugin.saveSettings();
    this.renderToolbar(); this.renderOptions(); this.redraw();
  }

  private toggleRuler() {
    this.ruler = this.ruler ? null : { x: this.centre()[0], y: this.centre()[1], angle: 0 };
    this.renderToolbar(); this.redraw();
  }

  private button(parent: HTMLElement, icon: string, label: string, fn: (e: MouseEvent) => void, active = false): HTMLElement {
    const b = parent.createEl("button", { cls: "dn-btn", attr: { "aria-label": label, title: label } });
    setIcon(b, icon);
    if (active) b.addClass("is-active");
    b.addEventListener("click", (e) => { fn(e); this.keepFocus(); });
    return b;
  }

  /** Re-rendering a toolbar removes the focused button, which would silence keyboard shortcuts. */
  private keepFocus() {
    if (!this.editor && (document.activeElement === document.body || !document.activeElement)) this.contentEl.focus({ preventScroll: true });
  }

  refresh() {
    if (!this.toolbar) return;
    this.renderToolbar(); this.renderOptions(); this.renderFooter(); this.renderThumbs();
    this.resize(); this.redraw();
  }

  private renderToolbar() {
    const t = this.toolbar;
    t.empty();
    for (const [id, icon, label, key] of TOOLS) this.button(t, icon, `${label} (${key.toUpperCase()})`, () => this.setTool(id), this.s.tool === id).dataset.tool = id;
    t.createDiv({ cls: "dn-sep" });
    this.button(t, "ruler", "Ruler (R)", () => this.toggleRuler(), !!this.ruler);
    this.button(t, "image-plus", "Insert image", () => this.pickFile("image/*", (f) => void this.addImageFile(f)));
    t.createDiv({ cls: "dn-sep" });
    this.button(t, "undo-2", "Undo", () => this.undo());
    this.button(t, "redo-2", "Redo", () => this.redo());
    this.button(t, "more-horizontal", "Import and export", (e) => this.moreMenu(e));
  }

  private renderOptions() {
    const o = this.options;
    if (!o) return;
    o.empty();
    const tool = this.s.tool, save = () => { void this.plugin.saveSettings(); this.renderOptions(); this.redraw(); };
    const toggle = (label: string, on: boolean, fn: () => void) => { const b = o.createEl("button", { cls: "dn-chip", text: label }); if (on) b.addClass("is-active"); b.addEventListener("click", () => { fn(); save(); this.keepFocus(); }); };
    const swatches = (current: string, pick: (c: string) => void) => {
      for (const c of PALETTE) {
        const b = o.createEl("button", { cls: "dn-swatch", attr: { "aria-label": c } });
        b.style.backgroundColor = c;
        if (c === current) b.addClass("is-active");
        b.addEventListener("click", () => { pick(c); this.keepFocus(); });
      }
      const custom = o.createEl("input", { cls: "dn-color", attr: { type: "color", "aria-label": "Custom colour" } });
      custom.value = current;
      custom.addEventListener("change", () => pick(custom.value));
    };
    const slider = (value: number, min: number, max: number, set: (v: number) => void) => {
      const i = o.createEl("input", { cls: "dn-size", attr: { type: "range", min: String(min), max: String(max), step: "1", "aria-label": "Size" } });
      i.value = String(value);
      const out = o.createSpan({ cls: "dn-value", text: String(value) });
      i.addEventListener("input", () => { set(Number(i.value)); out.setText(i.value); void this.plugin.saveSettings(); this.redraw(); });
    };

    if (this.selection.size) {
      o.createSpan({ cls: "dn-value", text: `${this.selection.size} selected` });
      this.button(o, "copy", "Copy", () => this.copy());
      this.button(o, "copy-plus", "Duplicate", () => this.duplicate());
      this.button(o, "arrow-up-to-line", "Bring to front", () => this.reorder(true));
      this.button(o, "arrow-down-to-line", "Send to back", () => this.reorder(false));
      this.button(o, "trash-2", "Delete", () => this.deleteSelection());
      swatches("", (c) => this.mapSelection((x) => (x.type === "image" ? x : x.type === "shape" ? { ...x, color: c, fill: x.fill ? c : null } : { ...x, color: c })));
      return;
    }
    if (isPen(tool) || tool === "shape" || tool === "text") {
      if (tool === "shape") {
        const sel = o.createEl("select", { cls: "dropdown", attr: { "aria-label": "Shape" } });
        for (const k of ["line", "arrow", "double-arrow", "rect", "ellipse", "triangle", "diamond", "star"] as ShapeKind[]) sel.createEl("option", { value: k, text: k === "rect" ? "rectangle" : k });
        sel.value = this.s.shape;
        sel.addEventListener("change", () => { this.s.shape = sel.value as ShapeKind; save(); });
        toggle("Fill", this.s.fill, () => (this.s.fill = !this.s.fill));
        toggle("Dashed", this.s.dashed, () => (this.s.dashed = !this.s.dashed));
      }
      if (tool === "text") toggle("Sticky note", this.s.sticky, () => (this.s.sticky = !this.s.sticky));
      swatches(this.s.colors[tool], (c) => { this.s.colors[tool] = c; save(); });
      const [min, max] = tool === "highlighter" ? [8, 60] : tool === "text" ? [10, 72] : [1, 30];
      slider(this.s.sizes[tool], min, max, (v) => (this.s.sizes[tool] = v));
      if (isPen(tool)) toggle("Hold for shape", this.s.holdShape, () => (this.s.holdShape = !this.s.holdShape));
    } else if (tool === "eraser") {
      toggle("Whole stroke", this.s.eraser === "stroke", () => (this.s.eraser = "stroke"));
      toggle("Partial", this.s.eraser === "partial", () => (this.s.eraser = "partial"));
      slider(this.s.eraserSize, 4, 60, (v) => (this.s.eraserSize = v));
    } else {
      const hint: Record<string, string> = { lasso: "Circle items or tap one. Drag to move, use the handles to resize or rotate.", space: "Drag down to add space, or up to remove it.", laser: "The trail fades and is never saved.", hand: "Drag to pan. Pinch or Ctrl + scroll to zoom." };
      o.createSpan({ cls: "dn-value", text: hint[tool] ?? "" });
      if (tool === "lasso" && clipboard) toggle("Paste", false, () => this.paste());
    }
  }

  private renderFooter() {
    const f = this.footer;
    if (!f) return;
    f.empty();
    this.button(f, "panel-left", "Page thumbnails", () => { this.thumbs.isShown() ? this.thumbs.hide() : this.thumbs.show(); this.renderThumbs(); });
    this.button(f, "chevron-left", "Previous page", () => this.goTo(this.pageIndex - 1));
    f.createSpan({ cls: "dn-value dn-pageno", text: `${this.pageIndex + 1} / ${this.doc.pages.length}` });
    this.button(f, "chevron-right", "Next page", () => this.goTo(this.pageIndex + 1));
    this.button(f, "file-plus", "Add page", () => this.addPage());
    this.button(f, "settings-2", "Page options", (e) => this.pageMenu(e));
    f.createDiv({ cls: "dn-grow" });
    this.button(f, "zoom-out", "Zoom out", () => this.zoom(1 / 1.25));
    f.createSpan({ cls: "dn-value", text: `${Math.round(this.scale * 100)}%` });
    this.button(f, "zoom-in", "Zoom in", () => this.zoom(1.25));
    this.button(f, "maximize", "Fit page", () => this.fit());
  }

  private renderThumbs() {
    const t = this.thumbs;
    if (!t || !t.isShown()) return;
    t.empty();
    this.doc.pages.forEach((p, i) => {
      const item = t.createDiv({ cls: "dn-thumb" });
      if (i === this.pageIndex) item.addClass("is-active");
      const img = item.createEl("img", { attr: { alt: `Page ${i + 1}` } });
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(pageSvg(this.doc, p));
      item.createSpan({ text: String(i + 1) });
      item.addEventListener("click", () => this.goTo(i));
    });
  }
}
