import { App, MarkdownRenderChild, MarkdownView, Notice, Plugin, PluginSettingTab, Setting, TAbstractFile, TFile, TFolder, normalizePath } from "obsidian";
import { DrawView, EXT, VIEW_TYPE } from "./view";
import { DEFAULTS, Settings } from "./settings";
import { newDoc, parseDoc, serializeDoc, PageSize, Paper } from "./model";
import { pageSvg } from "./render";

const BLOCK = "draw-notes";

export default class DrawNotesPlugin extends Plugin {
  settings: Settings = DEFAULTS;

  async onload() {
    const saved = ((await this.loadData()) ?? {}) as Partial<Settings>;
    this.settings = { ...DEFAULTS, ...saved, colors: { ...DEFAULTS.colors, ...saved.colors }, sizes: { ...DEFAULTS.sizes, ...saved.sizes } };
    this.registerView(VIEW_TYPE, (leaf) => new DrawView(leaf, this));
    this.registerExtensions([EXT], VIEW_TYPE);
    this.addRibbonIcon("pen-tool", "New drawing", () => void this.create());
    this.addCommand({ id: "new-drawing", name: "New drawing", callback: () => void this.create() });
    this.addCommand({
      id: "insert-drawing", name: "New drawing and embed it in this note",
      checkCallback: (checking) => {
        const md = this.app.workspace.getActiveViewOfType(MarkdownView);
        if (!md) return false;
        if (!checking) void this.create(undefined, false).then((file) => {
          if (!file) return;
          md.editor.replaceSelection(`\n\`\`\`${BLOCK}\n${file.path}\n\`\`\`\n`);
          void this.app.workspace.getLeaf("split").openFile(file);
        });
        return true;
      },
    });
    for (const kind of ["png", "svg", "pdf"] as const) {
      this.addCommand({
        id: `export-${kind}`, name: `Export drawing as ${kind.toUpperCase()}`,
        checkCallback: (checking) => {
          const v = this.app.workspace.getActiveViewOfType(DrawView);
          if (!v) return false;
          if (!checking) void v.exportAs(kind);
          return true;
        },
      });
    }
    this.registerEvent(this.app.workspace.on("file-menu", (menu, target: TAbstractFile) => {
      if (target instanceof TFolder) menu.addItem((i) => i.setTitle("New drawing").setIcon("pen-tool").onClick(() => void this.create(target.path)));
      if (target instanceof TFile && target.extension === "pdf") menu.addItem((i) => i.setTitle("Annotate with Draw Notes").setIcon("pen-tool").onClick(() => void this.annotate(target)));
    }));
    this.registerMarkdownCodeBlockProcessor(BLOCK, (source, el, ctx) => ctx.addChild(new Embed(el, this, source, ctx.sourcePath)));
    this.addSettingTab(new DrawSettings(this.app, this));
  }

  async saveSettings() { await this.saveData(this.settings); }

  async create(folder?: string, open = true, name?: string): Promise<TFile | null> {
    try {
      const dir = normalizePath(folder ?? (this.settings.folder || "/"));
      if (dir !== "/" && !this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
      const d = new Date(), two = (n: number) => String(n).padStart(2, "0");
      const stem = name ?? `Drawing ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}${two(d.getMinutes())}`;
      let path = "", n = 0;
      do { path = normalizePath(`${dir}/${stem}${n ? ` ${n}` : ""}.${EXT}`); n++; } while (this.app.vault.getAbstractFileByPath(path));
      const file = await this.app.vault.create(path, serializeDoc(newDoc(this.settings.pageSize, this.settings.paper, this.settings.paperColor)));
      if (open) await this.app.workspace.getLeaf(true).openFile(file);
      return file;
    } catch (e) {
      new Notice(`Could not create the drawing: ${(e as Error).message}`);
      return null;
    }
  }

  async annotate(pdf: TFile) {
    const file = await this.create(pdf.parent?.path, false, `${pdf.basename} (annotated)`);
    if (!file) return;
    const leaf = this.app.workspace.getLeaf(true);
    await leaf.openFile(file);
    if (leaf.view instanceof DrawView) await leaf.view.importPdf(await this.app.vault.readBinary(pdf));
  }
}

/** Preview of a drawing inside a note. */
class Embed extends MarkdownRenderChild {
  constructor(el: HTMLElement, private plugin: DrawNotesPlugin, private source: string, private from: string) { super(el); }

  onload() {
    this.registerEvent(this.plugin.app.vault.on("modify", (f) => { if (f === this.find()) void this.render(); }));
    void this.render();
  }

  private options() {
    const lines = this.source.split("\n").map((l) => l.trim()).filter(Boolean);
    const num = (k: string) => Number(lines.find((l) => l.startsWith(`${k}:`))?.split(":")[1]) || 0;
    const path = (lines.find((l) => !/^(page|width):/.test(l)) ?? "").replace(/^!?\[\[|\]\]$/g, "").split("|")[0];
    return { path, page: num("page") || 1, width: num("width") };
  }

  private find(): TFile | null {
    const { path } = this.options();
    if (!path) return null;
    const cache = this.plugin.app.metadataCache;
    // Fall back to the file name so embeds survive the drawing being moved.
    return cache.getFirstLinkpathDest(path, this.from) ?? cache.getFirstLinkpathDest(path.split("/").pop()!, this.from);
  }

  private async render() {
    const el = this.containerEl, file = this.find(), o = this.options();
    try {
      if (!file) throw new Error(`Drawing not found: ${o.path || "(no path given)"}`);
      const doc = parseDoc(await this.plugin.app.vault.cachedRead(file));
      const page = doc.pages[Math.min(doc.pages.length, o.page) - 1];
      el.empty();
      const box = el.createDiv({ cls: "dn-embed" });
      const img = box.createEl("img", { attr: { alt: file.basename, title: "Click to edit" } });
      img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(pageSvg(doc, page));
      if (o.width) img.style.width = `${o.width}px`;
      box.addEventListener("click", (e) => { e.preventDefault(); void this.plugin.app.workspace.getLeaf(true).openFile(file); });
    } catch (e) {
      el.empty();
      el.createDiv({ cls: "dn-embed-error", text: (e as Error).message });
    }
  }
}

class DrawSettings extends PluginSettingTab {
  constructor(app: App, private plugin: DrawNotesPlugin) { super(app, plugin); }

  display() {
    const el = this.containerEl, s = this.plugin.settings;
    el.empty();
    const save = () => void this.plugin.saveSettings();
    new Setting(el).setName("Folder for new drawings").addText((t) => t.setValue(s.folder).onChange((v) => { s.folder = v.trim(); save(); }));
    new Setting(el).setName("Default page size").addDropdown((d) => d.addOptions({ a4: "A4", "a4-landscape": "A4 landscape", letter: "Letter", wide: "Widescreen", infinite: "Infinite canvas" }).setValue(s.pageSize).onChange((v) => { s.pageSize = v as PageSize; save(); }));
    new Setting(el).setName("Default paper").addDropdown((d) => d.addOptions({ blank: "Blank", ruled: "Ruled", grid: "Grid", dotted: "Dotted", cornell: "Cornell", music: "Music" }).setValue(s.paper).onChange((v) => { s.paper = v as Paper; save(); }));
    new Setting(el).setName("Default paper colour").addColorPicker((c) => c.setValue(s.paperColor).onChange((v) => { s.paperColor = v; save(); }));
    new Setting(el).setName("Draw with finger").setDesc("Automatic: fingers draw until a stylus is detected, then they only pan and zoom.")
      .addDropdown((d) => d.addOptions({ auto: "Automatic", always: "Always", never: "Never" }).setValue(s.fingerDraw).onChange((v) => { s.fingerDraw = v as Settings["fingerDraw"]; save(); }));
    new Setting(el).setName("Hold to make shapes").setDesc("Pause at the end of a stroke to straighten it.").addToggle((t) => t.setValue(s.holdShape).onChange((v) => { s.holdShape = v; save(); }));
  }
}
