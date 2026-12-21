import { buildTimeline, sequentialIds, validateProject, type Project } from "@composer-ai/score-model";
import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { createFromTemplate, EXAMPLES, exportMidi, exportMusicXML, importMusicXML, parseXml, TEMPLATES } from "../src/index.js";

const errors = (p: Project) => validateProject(p).filter((i) => i.severity === "error");
const reimport = (p: Project) => importMusicXML(parseXml(exportMusicXML(p), DOMParser as never), sequentialIds("r"));

describe("내장 템플릿", () => {
  it.each(TEMPLATES.map((t) => [t.name, t] as const))("%s: 빈 작품이 유효하고 정보 항목이 채워져 있다", (_n, t) => {
    const p = createFromTemplate(t, { ids: sequentialIds("t") });
    expect(errors(p)).toEqual([]);
    expect(p.measures).toHaveLength(t.measures);
    expect(p.parts).toHaveLength(t.parts.length);
    expect(p.parts.every((x) => x.staves.every((s) => s.voices.every((v) => v.events.length === 0)))).toBe(true);
    expect([t.author, t.version, t.terms, t.description].every(Boolean)).toBe(true);
    const back = reimport(p);
    expect(back.report.lost).toEqual([]);
    expect(back.project.parts.map((x) => [x.name, x.instrument.id])).toEqual(p.parts.map((x) => [x.name, x.instrument.id]));
  });
  it("입력 값이 템플릿 기본값보다 우선한다", () => {
    const p = createFromTemplate(TEMPLATES[0]!, { title: "내 곡", keyFifths: -1, bpm: 60, measures: 4, time: { numerator: 3, denominator: 4 } });
    expect([p.title, p.measures.length, p.timeline.keySignatures[0]!.fifths, p.timeline.tempos[0]!.bpm, p.timeline.timeSignatures[0]!.numerator]).toEqual(["내 곡", 4, -1, 60, 3]);
  });
});

describe("예제 작품", () => {
  it.each(EXAMPLES.map((x) => [x.name, x] as const))("%s: 검증 오류 없음, 음이 마디 길이와 맞고 내보내기가 된다", (_n, x) => {
    const p = x.make(sequentialIds("x"), () => "2026-12-21T00:00:00.000Z");
    expect(errors(p)).toEqual([]);
    const tl = buildTimeline(p);
    let notes = 0;
    for (const part of p.parts)
      for (const staff of part.staves)
        for (const voice of staff.voices)
          for (const m of p.measures) {
            const evs = voice.events.filter((e) => e.position.measureId === m.id);
            if (!evs.length) continue;
            notes += evs.filter((e) => e.kind === "chord").length;
            const total = evs.reduce((s, e) => s + (e.duration.dots ? 1.5 : 1) * ({ half: 0.5, quarter: 0.25, eighth: 0.125 } as Record<string, number>)[e.duration.value]!, 0);
            expect(total).toBeCloseTo(1, 6);
          }
    expect(notes).toBeGreaterThan(20);
    expect(tl.measureIndex.size).toBe(p.measures.length);
    expect(exportMidi(p).length).toBeGreaterThan(100);
    expect(reimport(p).report.lost).toEqual([]);
    expect(x.source).toMatch(/선율/);
  });
  it("돌림노래: 클라리넷은 2마디 뒤에, 실음으로 플루트와 같은 선율", async () => {
    const { toMidi } = await import("@composer-ai/score-model");
    const p = EXAMPLES[2]!.make(sequentialIds("c"));
    const line = (i: number) =>
      p.parts[i]!.staves[0]!.voices[0]!.events.filter((e) => e.kind === "chord").map((e) => (e.kind === "chord" ? toMidi(e.notes[0]!.pitch) + p.parts[i]!.instrument.transposition.chromatic : 0));
    expect(line(1)).toEqual(line(0).map((n) => n - 12));
    expect(p.parts[1]!.staves[0]!.voices[0]!.events[0]!.position.measureId).toBe(p.measures[2]!.id);
  });
});
