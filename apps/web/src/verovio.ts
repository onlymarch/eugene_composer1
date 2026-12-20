import { exportMusicXML } from "@composer-ai/io";
import type { Project } from "@composer-ai/score-model";

/**
 * Verovio(LGPL-3.0) 렌더러. 별도 파일(WASM + JS 모듈)로 불러오며 앱 코드와 섞어 수정하지 않는다.
 * Score Model → MusicXML → Verovio → SVG. MusicXML <note id>가 SVG 요소 id로 보존된다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Toolkit = any;
let toolkit: Promise<Toolkit> | null = null;

export function getToolkit(): Promise<Toolkit> {
  toolkit ??= (async () => {
    const [{ default: createVerovioModule }, { VerovioToolkit }] = await Promise.all([import("verovio/wasm"), import("verovio/esm")]);
    const mod = await createVerovioModule();
    return new VerovioToolkit(mod);
  })();
  return toolkit;
}

export async function renderScore(project: Project, widthPx: number, zoom: number): Promise<string> {
  const tk = await getToolkit();
  const scale = Math.round(50 * zoom);
  tk.setOptions({
    pageWidth: Math.max(600, Math.floor((widthPx * 100) / scale)),
    pageHeight: 60000,
    adjustPageHeight: true,
    scale,
    breaks: "auto",
    footer: "none",
    header: "none",
    pageMarginLeft: 30,
    pageMarginRight: 30,
    pageMarginTop: 30,
    svgViewBox: false,
  });
  if (!tk.loadData(exportMusicXML(project))) throw new Error(`악보를 그릴 수 없습니다: ${tk.getLog()}`);
  let html = "";
  const pages = tk.getPageCount();
  for (let i = 1; i <= pages; i++) html += tk.renderToSVG(i);
  return html;
}
