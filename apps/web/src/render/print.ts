import { exportMusicXML } from "@composer-ai/io";
import type { Project } from "@composer-ai/score-model";
import { buildLayout, createOsmd } from "./osmd";

/**
 * 인쇄용 출력 (M4): 작품을 A4·Letter 세로 페이지로 다시 그린 뒤 PDF 또는 PNG로 만든다.
 *
 * - 그리기: 편집 화면과 같은 OSMD 설정(createOsmd)에 페이지 형식만 바꾼다. 화면 밖 임시 상자에 그리고 지운다.
 * - PDF: jsPDF(MIT) + svg2pdf.js(MIT). 악보 기호는 SVG 경로라 벡터 그대로 들어간다.
 *   글자는 PDF 기본 글꼴에 한글이 없어서, 한글 부분 글꼴(Noto Sans KR 수정본, OFL-1.1)을 처음 쓸 때 내려받아 넣는다.
 * - PNG: SVG → canvas. 해상도는 PNG_DPI. 한 페이지면 .png, 여러 페이지면 페이지별 PNG를 zip으로 묶는다.
 */
export type Paper = "A4" | "Letter";
export const PAPER_MM: Record<Paper, { w: number; h: number }> = { A4: { w: 210, h: 297 }, Letter: { w: 215.9, h: 279.4 } };
export const PNG_DPI = 200;
const PDF_FONT = "ComposerSansKR";

export interface PrintPages {
  svgs: SVGSVGElement[];
  paper: Paper;
  dispose(): void;
}

/** 작품을 인쇄용 페이지로 그린다. 끝나면 dispose()로 임시 상자를 지운다. */
export async function renderPages(project: Project, paper: Paper): Promise<PrintPages> {
  const box = document.createElement("div");
  // 화면에는 보이지 않지만 글자 크기 측정이 되도록 문서 안에 둔다 (display:none이면 OSMD가 크기를 재지 못한다).
  box.style.cssText = "position:absolute;left:-20000px;top:0;width:1000px;visibility:hidden;pointer-events:none";
  box.setAttribute("aria-hidden", "true");
  document.body.appendChild(box);
  try {
    const osmd = await createOsmd(box, paper === "A4" ? "A4_P" : "Letter_P");
    osmd.EngravingRules.VoiceSpacingMultiplierVexflow *= project.layout?.noteSpacing ?? 1;
    await osmd.load(exportMusicXML(project));
    osmd.zoom = 1;
    osmd.render();
    // 매핑 결과는 쓰지 않는다. 쉼표 숨김 성부의 쉼표를 감추는 처리를 편집 화면과 똑같이 하려고 부른다.
    buildLayout(osmd, project, box);
    const svgs = [...box.querySelectorAll("svg")] as SVGSVGElement[];
    if (!svgs.length) throw new Error("인쇄용 페이지를 그리지 못했습니다.");
    return { svgs, paper, dispose: () => box.remove() };
  } catch (e) {
    box.remove();
    throw e;
  }
}

let fontData: Promise<string> | null = null;
/** 한글 글꼴(약 2.4MB)은 PDF를 처음 만들 때 한 번만 내려받는다. */
function loadPdfFont(): Promise<string> {
  fontData ??= (async () => {
    const res = await fetch(new URL("fonts/ComposerSansKR-Regular.ttf", document.baseURI));
    if (!res.ok) throw new Error(`PDF 글꼴을 불러오지 못했습니다 (${res.status}).`);
    const bytes = new Uint8Array(await res.arrayBuffer());
    let bin = "";
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  })();
  fontData.catch(() => (fontData = null));
  return fontData;
}

export async function pagesToPdf(pages: PrintPages): Promise<Uint8Array> {
  const [{ jsPDF }, font] = await Promise.all([import("jspdf"), loadPdfFont()]);
  await import("svg2pdf.js"); // jsPDF.prototype.svg 를 붙인다
  const { w, h } = PAPER_MM[pages.paper];
  const doc = new jsPDF({ unit: "mm", format: [w, h], orientation: "portrait", compress: true });
  doc.addFileToVFS(`${PDF_FONT}.ttf`, font);
  // 굵은·기울임 글꼴은 따로 없다. 같은 글꼴로 대신한다 (제목도 보통 굵기로 나온다).
  for (const style of ["normal", "bold", "italic", "bolditalic"]) doc.addFont(`${PDF_FONT}.ttf`, PDF_FONT, style);
  doc.setFont(PDF_FONT, "normal");
  doc.setProperties({ title: "", creator: "COMPOSER AI" });
  for (let i = 0; i < pages.svgs.length; i++) {
    const svg = pages.svgs[i]!;
    for (const t of svg.querySelectorAll("text, tspan")) {
      // 라틴 글자만 있는 글자(셈여림 p·f, 템포, 악기 이름 등)는 PDF 내장 Times(굵게·기울임 있음)로 둔다.
      // 한글·♭ 등 내장 글꼴(WinAnsi)에 없는 글자가 있으면 한글 글꼴을 쓴다.
      const family = /^[\u0020-\u007e\u00a0-\u00ff]*$/.test(t.textContent ?? "") ? "times" : PDF_FONT;
      t.setAttribute("font-family", family);
      (t as SVGElement).style.fontFamily = family;
      // VexFlow가 쓰는 "14pt" 같은 pt 단위 글자 크기를 svg2pdf가 그리지 못해 글자가 빠진다
      // (템포 숫자·번호 괄호·8va·Fine 등에서 확인). px로 바꾼다 (1pt = 4/3px).
      const fs = t.getAttribute("font-size");
      const m = fs && /^([\d.]+)pt$/.exec(fs.trim());
      if (m) t.setAttribute("font-size", `${(Number(m[1]) * 4) / 3}px`);
    }
    if (i > 0) doc.addPage([w, h], "portrait");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (doc as any).svg(svg, { x: 0, y: 0, width: w, height: h });
  }
  return new Uint8Array(doc.output("arraybuffer"));
}

/** 페이지 하나를 PNG로. 흰 바탕을 깐다. */
export async function pageToPng(svg: SVGSVGElement, paper: Paper, dpi = PNG_DPI): Promise<Uint8Array> {
  const { w, h } = PAPER_MM[paper];
  const pxW = Math.round((w / 25.4) * dpi);
  const pxH = Math.round((h / 25.4) * dpi);
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  if (!clone.getAttribute("viewBox")) clone.setAttribute("viewBox", `0 0 ${svg.width.baseVal.value} ${svg.height.baseVal.value}`);
  clone.setAttribute("width", String(pxW));
  clone.setAttribute("height", String(pxH));
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = pxW;
    canvas.height = pxH;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, pxW, pxH);
    ctx.drawImage(img, 0, 0, pxW, pxH);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/png"));
    if (!blob) throw new Error("PNG를 만들지 못했습니다.");
    return new Uint8Array(await blob.arrayBuffer());
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * 페이지 고르기 문자열 해석. 빈 문자열은 전체. "1", "2-3", "1,3-4" 형식.
 * 범위를 벗어나거나 형식이 틀리면 null.
 */
export function parsePageRange(text: string, count: number): number[] | null {
  const t = text.replace(/\s+/g, "");
  if (!t) return Array.from({ length: count }, (_, i) => i + 1);
  const out = new Set<number>();
  for (const part of t.split(",")) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a || b > count) return null;
    for (let i = a; i <= b; i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}
