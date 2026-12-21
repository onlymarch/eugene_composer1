import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { sequentialIds } from "@composer-ai/score-model";
import { exportMusicXML, importMusicXML, largePiano, MusicXMLImportError, parseXml, TEST_SCORES } from "../src/index.js";

const parse = (xml: string) => parseXml(xml, DOMParser as unknown as { new (): globalThis.DOMParser });
/** id 속성은 새로 만들어지므로 비교에서 뺀다. */
const noIds = (xml: string) => xml.replace(/ id="[^"]*"/g, (m) => (/ id="P\d+(-I1)?"/.test(m) ? m : ""));

describe("MusicXML 가져오기 (M4): 내보내기 → 가져오기 → 내보내기 왕복", () => {
  const all = { ...TEST_SCORES, large: (ids: () => string) => largePiano(12, ids) };
  for (const [name, make] of Object.entries(all)) {
    it(`${name}: 다시 내보낸 MusicXML이 같고(ID 제외), 손실 0건·검증 오류 0건`, () => {
      const xml = exportMusicXML(make(sequentialIds(name)));
      const { project, report } = importMusicXML(parse(xml), sequentialIds("i"));
      expect(report.lost).toEqual([]);
      expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
      const again = exportMusicXML(project);
      expect(noIds(again)).toBe(noIds(xml));
    });
  }
});

describe("MusicXML 가져오기: 손실 보고와 오류", () => {
  it("모르는 요소는 버리고 경로·개수·마디 번호를 보고한다", () => {
    const xml = `<?xml version="1.0"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Flute</part-name></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>
<harmony><root><root-step>C</root-step></root><kind>major</kind></harmony>
<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><lyric><text>la</text></lyric></note></measure>
<measure number="2"><note><grace/><pitch><step>D</step><octave>5</octave></pitch><voice>1</voice><type>eighth</type></note><note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type><lyric><text>la</text></lyric></note></measure></part></score-partwise>`;
    const { project, report } = importMusicXML(parse(xml), sequentialIds("x"));
    const byEl = Object.fromEntries(report.lost.map((l) => [l.element, l]));
    expect(byEl["note/lyric"]).toEqual({ element: "note/lyric", count: 2, measures: ["1", "2"] });
    expect(byEl["measure/harmony"]?.count).toBe(1);
    expect(byEl["note/grace(꾸밈음)"]?.measures).toEqual(["2"]);
    expect(project.parts[0]!.instrument.id).toBe("flute");
    const evs = project.parts[0]!.staves[0]!.voices[0]!.events;
    expect(evs).toHaveLength(2);
  });

  it("카탈로그에 없는 악기는 일반 악기로 가져오고 메모를 남긴다", () => {
    const xml = `<score-partwise><part-list><score-part id="P1"><part-name>Ocarina</part-name><midi-instrument id="P1-I1"><midi-program>80</midi-program></midi-instrument></score-part></part-list>
<part id="P1"><measure number="1"><attributes><divisions>2</divisions></attributes><note><pitch><step>A</step><alter>-1</alter><octave>4</octave></pitch><duration>3</duration><voice>1</voice><dot/></note><note><rest/><duration>5</duration><voice>1</voice></note></measure></part></score-partwise>`;
    const { project, report } = importMusicXML(parse(xml), sequentialIds("y"));
    expect(project.parts[0]!.instrument).toMatchObject({ id: "imported", name: "Ocarina", midiProgram: 79 });
    expect(report.notes.some((n) => n.includes("Ocarina"))).toBe(true);
    expect(report.notes.some((n) => n.includes("4/4"))).toBe(true);
    // <type>이 없으면 길이로 찾는다: 3/8 = 점4분, 5/8 → 해석 실패
    const e = project.parts[0]!.staves[0]!.voices[0]!.events;
    expect(e[0]!.duration).toEqual({ value: "quarter", dots: 1 });
    expect(report.lost.some((l) => l.element === "note/길이 해석 실패")).toBe(true);
  });

  it("score-timewise와 XML 아닌 문서는 오류", () => {
    expect(() => importMusicXML(parse("<score-timewise/>"))).toThrow(MusicXMLImportError);
    expect(() => importMusicXML(parse("<html/>"))).toThrow(MusicXMLImportError);
  });
});

import { readMxl, writeMxl, isZip } from "../src/index.js";
import { unzipSync, strFromU8 } from "fflate";
describe("MXL 압축 파일", () => {
  it("쓰기: mimetype이 첫 항목, container.xml이 본문을 가리킨다. 읽기: 같은 MusicXML", () => {
    const xml = exportMusicXML(TEST_SCORES.chamber(sequentialIds("c")));
    const z = writeMxl(xml);
    expect(isZip(z)).toBe(true);
    const files = unzipSync(z);
    expect(Object.keys(files)[0]).toBe("mimetype");
    expect(strFromU8(files.mimetype!)).toBe("application/vnd.recordare.musicxml");
    expect(strFromU8(files["META-INF/container.xml"]!)).toContain('full-path="score.musicxml"');
    expect(readMxl(z)).toBe(xml);
    const { project } = importMusicXML(parse(readMxl(z)), sequentialIds("m"));
    expect(noIds(exportMusicXML(project))).toBe(noIds(xml));
  });
  it("압축이 아니거나 본문이 없으면 오류", () => {
    expect(() => readMxl(new Uint8Array([1, 2, 3]))).toThrow();
  });
});
