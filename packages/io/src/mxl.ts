import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * MXL(압축 MusicXML) 읽기·쓰기 (M4).
 * 규격: zip 안의 META-INF/container.xml이 본문 파일(rootfile full-path)을 가리킨다.
 * 쓰기: 첫 항목은 압축하지 않은 "mimetype"이다 (MusicXML 3.0 이후 권장).
 */

export const MXL_MIME = "application/vnd.recordare.musicxml";

export class MxlError extends Error {}

/** zip 파일인지 (PK\x03\x04로 시작). */
export const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

export function readMxl(bytes: Uint8Array): string {
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes);
  } catch (e) {
    throw new MxlError(`압축을 풀 수 없습니다: ${(e as Error).message}`);
  }
  const container = files["META-INF/container.xml"];
  let path: string | undefined;
  if (container) {
    const m = /<rootfile\b[^>]*\bfull-path\s*=\s*"([^"]+)"/.exec(strFromU8(container));
    path = m?.[1];
  }
  // container.xml이 없거나 경로가 틀리면 META-INF 밖의 첫 .xml/.musicxml 파일
  if (!path || !files[path]) path = Object.keys(files).find((f) => !f.startsWith("META-INF/") && /\.(musicxml|xml)$/i.test(f));
  if (!path || !files[path]) throw new MxlError("압축 파일 안에 MusicXML 본문이 없습니다.");
  return strFromU8(files[path]!);
}

export function writeMxl(musicXml: string, name = "score.musicxml"): Uint8Array {
  const container =
    `<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles>` +
    `<rootfile full-path="${name}" media-type="application/vnd.recordare.musicxml+xml"/>` +
    `</rootfiles></container>\n`;
  return zipSync({
    mimetype: [strToU8(MXL_MIME), { level: 0 }],
    "META-INF/container.xml": strToU8(container),
    [name]: strToU8(musicXml),
  });
}
