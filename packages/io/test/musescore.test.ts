/**
 * MuseScore 왕복 시험 (M4 통과 조건). MuseScore(GPL)는 시험 도구로만 쓰고 배포하지 않는다.
 * 설치: apt-get install musescore3. 실행 파일이 없으면 건너뛴다. 다른 판은 MSCORE=/경로 로 지정한다.
 * 확인한 판: MuseScore 3.2.3 (Ubuntu 24.04), MuseScore Studio 4.7.0 testing 빌드(260430144, 정식판 아님).
 *
 * MuseScore 4는 설정 "import/musicXml/importInferTextType"(기본값 꺼짐)이 켜져야 Segno·Coda·Fine·D.S.를 기호로 만든다.
 * 꺼진 상태로 다시 저장하면 Segno·Coda가 사라진다. 이 시험은 4에서 그 설정을 켜는 옵션을 붙인다.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildTimeline, type Project, sequentialIds, toMidi } from "@composer-ai/score-model";
import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { EXAMPLES, exportMusicXML, importMidi, importMusicXML, parseXml, TEST_SCORES } from "../src/index.js";

const bin = process.env.MSCORE ?? "mscore3";
const env = { ...process.env, QT_QPA_PLATFORM: "offscreen" };
const version = spawnSync(bin, ["--version"], { env, timeout: 60000, encoding: "utf8" });
const available = version.status === 0;
const major = Number(/MuseScore\S*\s+(\d+)\./.exec(`${version.stdout}${version.stderr}`)?.[1] ?? 0);
const options = major >= 4 ? ["--musicxml-infer-text-type"] : [];

function convert(xml: string, ext: "musicxml" | "mid"): Uint8Array {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ms-"));
  try {
    fs.writeFileSync(path.join(dir, "in.musicxml"), xml);
    execFileSync(bin, [...options, "-o", path.join(dir, `out.${ext}`), path.join(dir, "in.musicxml")], { env, stdio: "pipe", timeout: 90000 });
    return new Uint8Array(fs.readFileSync(path.join(dir, `out.${ext}`)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** ID를 뺀 악보 내용. 줄바꿈은 MuseScore가 자기 배치대로 새로 쓰므로 비교에서 뺀다. */
function content(p: Project) {
  const tl = buildTimeline(p);
  const at = (x: { measureId: string; offset: { n: number; d: number } }) => `${tl.measureIndex.get(x.measureId)}@${x.offset.n}/${x.offset.d}`;
  const sorted = (o: object) => JSON.stringify(Object.entries(o).filter(([k]) => k !== "id" && k !== "systemBreak").sort());
  return {
    parts: p.parts.map((x) => `${x.instrument.id}:${x.name.replaceAll("♭", "b")}:${x.staves.length}`),
    notes: p.parts.flatMap((part, pi) =>
      part.staves.flatMap((s, si) =>
        s.voices.flatMap((v) =>
          v.events.flatMap((e) =>
            e.kind === "chord"
              ? [`${pi}.${si} ${at(e.position)} ${JSON.stringify(e.duration)} ${e.notes.map((n) => `${n.pitch.step}${n.pitch.alter}${n.pitch.octave}${n.tieToNext ? "~" : ""}`).sort()} ${JSON.stringify([...(e.marks ?? [])].sort())}`]
              : [],
          ),
        ),
      ),
    ),
    measures: p.measures.map(sorted),
    keys: p.timeline.keySignatures.map((k) => `${tl.measureIndex.get(k.measureId)}:${k.fifths}`),
    times: p.timeline.timeSignatures.map((t) => `${tl.measureIndex.get(t.measureId)}:${t.numerator}/${t.denominator}`),
    tempos: p.timeline.tempos.map((t) => `${at(t.position)}:${t.bpm}`),
  };
}

/**
 * MuseScore 3.2.3은 <mordent/>·<inverted-mordent/>를 만나면 그 뒤를 읽지 못한다
 * (손으로 쓴 최소 파일 8음 중 2음만 읽는 것을 확인). 우리 파일은 MusicXML 규격에 맞으므로 내보내기는 바꾸지 않고, 이 시험에서만 뺀다.
 */
const withoutMordents = (xml: string) => xml.replace(/<ornaments><(inverted-)?mordent\/><\/ornaments>/g, "");

const scores = [
  ...Object.entries(TEST_SCORES).map(([n, make]) => [n, () => make(sequentialIds(n))] as const),
  ...EXAMPLES.map((x) => [x.id, () => x.make(sequentialIds(x.id))] as const),
];
const read = (bytes: Uint8Array) => importMusicXML(parseXml(new TextDecoder().decode(bytes), DOMParser as never), sequentialIds("r"));

describe.skipIf(!available)(`MuseScore 왕복 (${bin})`, () => {
  it.each(scores)("%s: MusicXML을 MuseScore가 다시 저장해도 음·기호·마디가 같다", (name, make) => {
    const xml = name === "expressions" && major < 4 ? withoutMordents(exportMusicXML(make())) : exportMusicXML(make());
    const original = read(new TextEncoder().encode(xml)).project;
    const back = read(convert(xml, "musicxml")).project;
    expect(content(back)).toEqual(content(original));
  }, 120000);

  it.each(["fine", "dc", "dc-al-fine", "dc-al-coda", "ds", "ds-al-fine", "ds-al-coda", "to-coda"] as const)("점프 기호 %s가 MuseScore 왕복 뒤에도 같다", (jump) => {
    const base = TEST_SCORES.piano8!(sequentialIds("j"));
    const p: Project = { ...base, measures: base.measures.map((m, i) => ({ ...m, ...(i === 1 && { segno: true }), ...(i === 5 && { coda: true }), ...(i === 3 && { jump }) })) };
    const back = read(convert(exportMusicXML(p), "musicxml")).project;
    expect(back.measures.map((m) => [!!m.segno, !!m.coda, m.jump ?? ""])).toEqual(p.measures.map((m) => [!!m.segno, !!m.coda, m.jump ?? ""]));
  }, 120000);

  it.each(scores.filter(([n]) => n !== "expressions"))("%s: MuseScore가 만든 MIDI를 가져오면 파트 수·음높이 종류·마디 수가 같다", (_n, make) => {
    const p = make();
    const back = importMidi(convert(exportMusicXML(p), "mid"), { ids: sequentialIds("m") }).project;
    const pitches = (x: Project) =>
      x.parts
        .map((pt) => [...new Set(pt.staves.flatMap((s) => s.voices.flatMap((v) => v.events.flatMap((e) => (e.kind === "chord" ? e.notes.map((n) => toMidi(n.pitch)) : [])))))].sort().join("."))
        .sort();
    expect(back.parts).toHaveLength(p.parts.length);
    expect(pitches(back)).toEqual(pitches(p));
    expect(back.measures).toHaveLength(p.measures.length);
  }, 120000);
});
