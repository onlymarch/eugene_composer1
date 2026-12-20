import { exportMusicXML } from "@composer-ai/io";
import type { Id, Project } from "@composer-ai/score-model";
import type { Adapter } from "./types.js";

/** 후보 C: Score Model → MusicXML → Verovio(WASM) → SVG. 모든 페이지를 그린다. */
export function createVerovioAdapter(): Adapter {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let tk: any;
  let root: HTMLElement | null = null;
  return {
    name: "verovio",
    async init() {
      const [{ default: createVerovioModule }, { VerovioToolkit }] = await Promise.all([
        import("verovio/wasm"),
        import("verovio/esm"),
      ]);
      const mod = await createVerovioModule();
      tk = new VerovioToolkit(mod);
      tk.setOptions({ pageWidth: 2200, pageHeight: 2970, scale: 50, adjustPageHeight: true, breaks: "auto", footer: "none" });
    },
    async render(project: Project, container: HTMLElement) {
      root = container;
      const ok = tk.loadData(exportMusicXML(project));
      if (!ok) throw new Error(`verovio load failed: ${tk.getLog()}`);
      const pages = tk.getPageCount();
      let html = "";
      for (let i = 1; i <= pages; i++) html += tk.renderToSVG(i);
      container.innerHTML = html;
      return { pages };
    },
    locate(noteId: Id) {
      return root?.querySelector(`[id="${CSS.escape(noteId)}"]`) ?? null;
    },
    identify(el: Element) {
      return el.closest("g.note, g.rest, g.mRest")?.id ?? null;
    },
    granularity: "note",
  };
}
