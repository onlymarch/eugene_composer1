import { describe, expect, it } from "vitest";
import {
  accidentalsForMeasure,
  buildTimeline,
  clefAt,
  CLEFS,
  createEditorState,
  createPart,
  frac,
  validateProject,
  writtenKeyFifths,
  ZERO,
} from "../src/index.js";
import { chord, pianoProject, q, run } from "./helpers.js";

describe("피아노 대보표 (기획서 3.2, 부록 B-6)", () => {
  it("한 피아노 파트 안에 높은음자리표·낮은음자리표 두 오선이 있다", () => {
    const { project, piano } = pianoProject();
    expect(project.parts).toHaveLength(1);
    expect(piano.staves).toHaveLength(2);
    expect(piano.staves[0]!.clefs[0]!.clef).toEqual(CLEFS.treble);
    expect(piano.staves[1]!.clefs[0]!.clef).toEqual(CLEFS.bass);
  });

  it("두 오선은 같은 마디 ID를 공유하므로 마디선·시간축이 정렬된다", () => {
    let { project, ids, rhVoice, lhVoice, m } = pianoProject(2);
    let s = createEditorState(project);
    s = run(s, [
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(1), q(2), "quarter", ["E5"]) },
      { type: "insertEvent", voiceId: lhVoice, event: chord(ids, m(1), q(2), "quarter", ["C3", "G3"]) },
    ]);
    const tl = buildTimeline(s.project);
    const [rhE, lhE] = s.project.parts[0]!.staves.map((st) => st.voices[0]!.events[0]!);
    expect(tl.absolute(rhE!.position)).toEqual(tl.absolute(lhE!.position));
    expect(tl.absolute(rhE!.position)).toEqual(frac(3, 2)); // 1마디(4/4) + 2박
  });

  it("validate: 새 프로젝트는 Error·Warning이 없다", () => {
    expect(validateProject(pianoProject().project)).toEqual([]);
  });
});

describe("박자·템포 시간축 (기획서 3.4)", () => {
  it("4/4 → 3/4(3마디) → 6/8(5마디): 마디 시작 위치를 다시 계산한다", () => {
    let { project, ids, m } = pianoProject(6);
    let s = createEditorState(project);
    s = run(s, [
      { type: "setTimeSignature", id: ids(), measureId: m(2), numerator: 3, denominator: 4 },
      { type: "setTimeSignature", id: ids(), measureId: m(4), numerator: 6, denominator: 8 },
    ]);
    const tl = buildTimeline(s.project);
    expect(tl.measureLengths).toEqual([frac(1), frac(1), frac(3, 4), frac(3, 4), frac(3, 4), frac(3, 4)]);
    expect(tl.measureStarts.at(-1)).toEqual(frac(5));
  });

  it("템포 변경: ♩=120 2마디 후 ♩=60 → 3마디 시작 = 4초, 4마디 시작 = 8초", () => {
    let { project, ids, m } = pianoProject(4);
    let s = createEditorState(project);
    s = run(s, [
      { type: "setTempo", id: "ignored", position: { measureId: m(0), offset: ZERO }, bpm: 120, beatUnit: frac(1, 4) },
      { type: "setTempo", id: ids(), position: { measureId: m(2), offset: ZERO }, bpm: 60, beatUnit: frac(1, 4) },
    ]);
    const tl = buildTimeline(s.project);
    expect(tl.seconds(tl.measureStarts[2]!)).toBeCloseTo(4);
    expect(tl.seconds(tl.measureStarts[3]!)).toBeCloseTo(8);
    expect(s.project.timeline.tempos).toHaveLength(2); // 같은 위치 템포는 새로 만들지 않고 수정
  });

  it("못갖춘마디: 첫 마디 actualLength = 1/4", () => {
    const { project } = pianoProject(3);
    project.measures[0]!.actualLength = frac(1, 4);
    const tl = buildTimeline(project);
    expect(tl.measureStarts.slice(0, 3)).toEqual([ZERO, frac(1, 4), frac(5, 4)]);
  });
});

describe("음자리표 변경 (기획서 3.5)", () => {
  it("2마디 3박에서 낮은음자리표 → 높은음자리표: 그 위치부터 적용된다", () => {
    let { project, ids, lh, m } = pianoProject(3);
    let s = createEditorState(project);
    s = run(s, [{ type: "setClef", id: ids(), staffId: lh.id, position: { measureId: m(1), offset: q(2) }, clef: CLEFS.treble }]);
    const staff = s.project.parts[0]!.staves[1]!;
    const tl = buildTimeline(s.project);
    expect(clefAt(staff, { measureId: m(1), offset: q(1) }, tl).clef).toEqual(CLEFS.bass);
    expect(clefAt(staff, { measureId: m(1), offset: q(2) }, tl).clef).toEqual(CLEFS.treble);
    expect(clefAt(staff, { measureId: m(2), offset: ZERO }, tl).clef).toEqual(CLEFS.treble);
  });
});

describe("임시표 효력과 조바꿈 (기획서 3.4)", () => {
  it("C장조: F#4 표시 → 같은 마디 F#4 생략 → F4는 제자리표 → 다음 마디에서 초기화", () => {
    let { project, ids, piano, rhVoice, m } = pianoProject(2);
    let s = createEditorState(project);
    const e1 = chord(ids, m(0), q(0), "quarter", ["F#4"]);
    const e2 = chord(ids, m(0), q(1), "quarter", ["F#4"]);
    const e3 = chord(ids, m(0), q(2), "quarter", ["F4"]);
    const e4 = chord(ids, m(0), q(3), "quarter", ["F#5"]); // 다른 옥타브는 별도
    const e5 = chord(ids, m(1), q(0), "quarter", ["F4"]);
    s = run(s, [e1, e2, e3, e4, e5].map((event) => ({ type: "insertEvent" as const, voiceId: rhVoice, event })));
    const p = s.project;
    const rh = p.parts[0]!.staves[0]!;
    const acc0 = accidentalsForMeasure(p, piano, rh, m(0));
    const n = (e: typeof e1) => (e.kind === "chord" ? e.notes[0]!.id : "");
    expect([acc0.get(n(e1)), acc0.get(n(e2)), acc0.get(n(e3)), acc0.get(n(e4))]).toEqual(["sharp", null, "natural", "sharp"]);
    expect(accidentalsForMeasure(p, piano, rh, m(1)).get(n(e5))).toBeNull();
  });

  it("G장조 → 2마디에서 F장조로 조바꿈: F#은 1마디에서 생략, B♭은 2마디에서 생략·B는 제자리표", () => {
    let { project, ids, piano, rhVoice, m } = pianoProject(2);
    project.timeline.keySignatures[0]!.fifths = 1;
    let s = createEditorState(project);
    const f = chord(ids, m(0), q(0), "quarter", ["F#4"]);
    const bb = chord(ids, m(1), q(0), "quarter", ["Bb4"]);
    const b = chord(ids, m(1), q(1), "quarter", ["B4"]);
    s = run(s, [
      { type: "setKeySignature", id: ids(), measureId: m(1), fifths: -1, mode: "major" },
      ...[f, bb, b].map((event) => ({ type: "insertEvent" as const, voiceId: rhVoice, event })),
    ]);
    const rh = s.project.parts[0]!.staves[0]!;
    const id = (e: typeof f) => (e.kind === "chord" ? e.notes[0]!.id : "");
    expect(accidentalsForMeasure(s.project, piano, rh, m(0)).get(id(f))).toBeNull();
    const a1 = accidentalsForMeasure(s.project, piano, rh, m(1));
    expect(a1.get(id(bb))).toBeNull();
    expect(a1.get(id(b))).toBe("natural");
  });

  it("이조 악기: 실음 C장조에서 B♭ 클라리넷 기보 조표는 D장조(+2), F 호른은 G장조(+1)", () => {
    const { project } = pianoProject();
    const cl = createPart("clarinet-bb", project.measures[0]!.id);
    const hn = createPart("horn-f", project.measures[0]!.id);
    expect(writtenKeyFifths(0, cl)).toBe(2);
    expect(writtenKeyFifths(0, hn)).toBe(1);
    expect(writtenKeyFifths(-3, cl)).toBe(-1); // 실음 E♭ → 기보 F
  });
});
