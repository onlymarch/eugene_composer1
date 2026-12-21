import { describe, expect, it } from "vitest";
import { buildPerformance, createPart, type EventMark, frac, type StaffMark, toMidi, parsePitch } from "../src/index.js";
import { chord, pianoProject, q } from "./helpers.js";

/** 오른손에 4분음표 8개(두 마디), 왼손에 온음표 2개. */
function score(marks: (at: (m: number, beat: number) => { measureId: string; offset: ReturnType<typeof q> }) => StaffMark[] = () => [], noteMarks: Record<number, EventMark[]> = {}) {
  const s = pianoProject(2);
  const at = (m: number, beat: number) => ({ measureId: s.m(m), offset: q(beat) });
  s.rh.voices[0]!.events = Array.from({ length: 8 }, (_, i) => {
    const e = chord(s.ids, s.m(Math.floor(i / 4)), q(i % 4), "quarter", ["C5"]);
    return e.kind === "chord" && noteMarks[i] ? { ...e, marks: noteMarks[i] } : e;
  });
  s.lh.voices[0]!.events = [0, 1].map((m) => chord(s.ids, s.m(m), q(0), "whole", ["C3"]));
  s.rh.marks = marks(at);
  return s;
}
const right = (p: ReturnType<typeof score>["project"]) => buildPerformance(p).filter((n) => n.midi === toMidi(parsePitch("C5")));
const left = (p: ReturnType<typeof score>["project"]) => buildPerformance(p).filter((n) => n.midi === toMidi(parsePitch("C3")));
const dyn = (id: string, position: ReturnType<typeof q> extends infer _ ? { measureId: string; offset: ReturnType<typeof q> } : never, value: "p" | "f" | "ff" | "sfz" | "fp"): StaffMark => ({ id, kind: "dynamic", position, value });

describe("셈여림 재생", () => {
  it("기호가 없으면 mf(80)이다", () => {
    expect(right(score().project).map((n) => n.velocity)).toEqual(Array(8).fill(80));
  });

  it("다음 기호까지 이어지고 대보표의 다른 오선에도 적용한다", () => {
    const s = score((at) => [dyn("a", at(0, 0), "p"), dyn("b", at(1, 0), "f")]);
    expect(right(s.project).map((n) => n.velocity)).toEqual([50, 50, 50, 50, 95, 95, 95, 95]);
    expect(left(s.project).map((n) => n.velocity)).toEqual([50, 95]);
  });

  it("sfz는 그 음만, fp는 f로 치고 p로 이어진다", () => {
    const s = score((at) => [dyn("a", at(0, 1), "sfz"), dyn("b", at(1, 0), "fp")]);
    expect(right(s.project).map((n) => n.velocity)).toEqual([80, 100, 80, 80, 95, 50, 50, 50]);
  });

  it("헤어핀은 끝 위치의 셈여림까지 고르게 변하고, 지속음에는 곡선이 생긴다", () => {
    const s = score((at) => [dyn("a", at(0, 0), "p"), { id: "h", kind: "hairpin", start: at(0, 0), end: at(1, 0), type: "crescendo" }, dyn("b", at(1, 0), "ff")]);
    expect(right(s.project).map((n) => n.velocity)).toEqual([50, 65, 80, 95, 110, 110, 110, 110]);
    expect(left(s.project)[0]!.curve).toEqual([{ at: frac(0), velocity: 50 }, { at: frac(1), velocity: 110 }]);
    expect(left(s.project)[1]!.curve).toBeUndefined();
  });

  it("끝에 기호가 없으면 한 단계만 변하고 그 세기가 이어진다", () => {
    const s = score((at) => [{ id: "h", kind: "hairpin", start: at(0, 0), end: at(0, 2), type: "diminuendo" }]);
    expect(right(s.project).map((n) => n.velocity)).toEqual([80, 73, 65, 65, 65, 65, 65, 65]);
  });

  it("악센트·마르카토는 세게, 스타카토는 짧게 낸다. 적힌 길이는 남는다", () => {
    const s = score(undefined, { 0: ["accent"], 1: ["marcato"], 2: ["staccato"], 3: ["staccatissimo"], 4: ["staccato", "tenuto"] });
    const n = right(s.project);
    expect(n.map((x) => x.velocity).slice(0, 3)).toEqual([96, 104, 80]);
    expect(n.slice(2, 5).map((x) => x.end)).toEqual([frac(5, 8), frac(13, 16), frac(19, 16)]);
    expect(n[2]!.writtenEnd).toEqual(frac(3, 4));
  });

  it("붙임줄로 이은 음은 마지막 음의 스타카토만큼만 줄인다", () => {
    const s = score(undefined, { 1: ["staccato"] });
    const first = s.rh.voices[0]!.events[0]!;
    if (first.kind === "chord") first.notes[0]!.tieToNext = true;
    const n = right(s.project)[0]!;
    expect(n.writtenEnd).toEqual(frac(1, 2));
    expect(n.end).toEqual(frac(3, 8));
  });

  it("다른 파트에는 적용하지 않는다", () => {
    const s = score((at) => [dyn("a", at(0, 0), "p")]);
    const flute = createPart("flute", s.m(0), s.ids);
    flute.staves[0]!.voices[0]!.events = [chord(s.ids, s.m(0), q(0), "whole", ["G5"])];
    s.project.parts.push(flute);
    expect(buildPerformance(s.project).find((n) => n.partIndex === 1)!.velocity).toBe(80);
  });
});
