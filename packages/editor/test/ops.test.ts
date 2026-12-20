import { describe, expect, it } from "vitest";
import {
  createEditorState,
  createPart,
  createProject,
  dur,
  type EditorState,
  execute,
  frac,
  parsePitch,
  sequentialIds,
  validateProject,
  type VoiceEvent,
  ZERO,
} from "@composer-ai/score-model";
import {
  addPitchToEvent,
  changeDuration,
  changeTimeSignature,
  type Cursor,
  decomposeRests,
  deleteEvent,
  type EditResult,
  enterAtCursor,
  pitchForLetter,
  shiftEvent,
  shiftSemitone,
} from "../src/index.js";

function setup(measures = 2, keyFifths = 0) {
  const ids = sequentialIds("e");
  const project = createProject({ measures, keyFifths, ids, now: () => "t" });
  project.parts.push(createPart("piano", project.measures[0]!.id, ids));
  const rh = project.parts[0]!.staves[0]!.voices[0]!.id;
  const lh = project.parts[0]!.staves[1]!.voices[0]!.id;
  return { state: createEditorState(project), ids, rh, lh, m: (i: number) => project.measures[i]!.id };
}

function apply(s: EditorState, r: EditResult): EditorState {
  if (!r.ok) throw new Error(r.message);
  const x = execute(s, r.commands, "t", () => "t");
  if (!x.ok) throw new Error(JSON.stringify(x.errors));
  return x.state;
}

const voiceEvents = (s: EditorState, staff = 0) =>
  [...s.project.parts[0]!.staves[staff]!.voices[0]!.events].sort((a, b) =>
    a.position.measureId === b.position.measureId
      ? a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d
      : s.project.measures.findIndex((m) => m.id === a.position.measureId) - s.project.measures.findIndex((m) => m.id === b.position.measureId),
  );
const describeEv = (e: VoiceEvent) =>
  `${e.kind === "rest" ? "r" : e.notes.map((n) => `${n.pitch.step}${n.pitch.alter === 1 ? "#" : n.pitch.alter === -1 ? "b" : ""}${n.pitch.octave}`).join("+")}:${e.duration.value}${".".repeat(e.duration.dots)}`;

describe("쉼표 분해", () => {
  it("박 경계에 맞춰 나눈다: 1/4~1 → 4분 + 2분", () => {
    expect(decomposeRests(frac(1, 4), frac(1)).map((r) => r.value)).toEqual(["quarter", "half"]);
    expect(decomposeRests(frac(3, 8), frac(1)).map((r) => r.value)).toEqual(["eighth", "half"]);
  });
});

describe("음표 입력 (기획서 3.3·8.3)", () => {
  it("빈 마디에 4분음표를 넣으면 나머지가 쉼표로 채워지고 커서가 이동한다", () => {
    const { state, ids, rh, m } = setup();
    const cur: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    const r = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch("C5")] }, dur("quarter"), ids);
    const s = apply(state, r);
    expect(voiceEvents(s).map(describeEv)).toEqual(["C5:quarter", "r:quarter", "r:half"]);
    expect(r.ok && r.cursor!.offset).toEqual(frac(1, 4));
    expect(validateProject(s.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("연속 입력: 4분음표 4개로 마디를 채우면 다음 마디로, 마지막 마디면 마디가 추가된다", () => {
    let { state, ids, rh, m } = setup(1);
    let cur: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    for (const p of ["C5", "D5", "E5", "F5"]) {
      const r = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch(p)] }, dur("quarter"), ids);
      state = apply(state, r);
      if (r.ok) cur = r.cursor!;
    }
    expect(state.project.measures).toHaveLength(2);
    expect(cur.measureId).toBe(state.project.measures[1]!.id);
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:quarter", "D5:quarter", "E5:quarter", "F5:quarter"]);
  });

  it("마디 남은 길이보다 긴 음표는 거부한다", () => {
    const { state, ids, rh, m } = setup();
    const r = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(3, 4) }, { kind: "rest" }, dur("half"), ids);
    expect(r.ok).toBe(false);
  });

  it("쉼표 위에 음표를 넣으면 쉼표가 교체되고 빈 곳은 다시 쉼표가 된다", () => {
    let { state, ids, rh, m } = setup();
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("quarter"), ids));
    // 2분쉼표(1/2 위치) 자리에 8분음표
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 2) }, { kind: "chord", pitches: [parsePitch("G5")] }, dur("eighth"), ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:quarter", "r:quarter", "G5:eighth", "r:eighth", "r:quarter"]);
  });

  it("화음 추가, 점음표 길이 변경, 삭제(쉼표화) 후에도 마디 합계가 유지된다", () => {
    let { state, ids, rh, m } = setup();
    const r1 = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("quarter"), ids);
    state = apply(state, r1);
    const id = r1.ok ? r1.selectEventId! : "";
    state = apply(state, addPitchToEvent(state.project, id, parsePitch("E5"), ids));
    state = apply(state, changeDuration(state.project, id, dur("quarter", 1), ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5+E5:quarter.", "r:eighth", "r:half"]);
    state = apply(state, deleteEvent(state.project, id, ids));
    expect(voiceEvents(state)).toEqual([]); // 음표가 없으면 쉼표를 지워 온쉼표 마디로 되돌린다
  });
});

describe("음높이 결정", () => {
  it("문자 입력은 조표를 따르고 직전 음과 가까운 옥타브를 고른다", () => {
    let { state, ids, rh, m } = setup(2, 1); // G장조
    const cur: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    expect(pitchForLetter(state.project, cur, "F")).toEqual(parsePitch("F#4")); // 높은음자리표 가운데(B4) 기준
    state = apply(state, enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch("A5")] }, dur("quarter"), ids));
    expect(pitchForLetter(state.project, { ...cur, offset: frac(1, 4) }, "C")).toEqual(parsePitch("C6"));
  });

  it("낮은음자리표 오선의 기본 옥타브는 D3 근처", () => {
    const { state, lh, m } = setup();
    expect(pitchForLetter(state.project, { voiceId: lh, measureId: m(0), offset: ZERO }, "C")).toEqual(parsePitch("C3"));
  });

  it("반음 이동: 위로 #, 아래로 ♭, 조표의 철자 우선", () => {
    expect(shiftSemitone(parsePitch("C4"), 1, 0)).toEqual(parsePitch("C#4"));
    expect(shiftSemitone(parsePitch("D4"), -1, 0)).toEqual(parsePitch("Db4"));
    expect(shiftSemitone(parsePitch("A4"), 1, -1)).toEqual(parsePitch("Bb4")); // F장조
    expect(shiftSemitone(parsePitch("B4"), 1, 0)).toEqual(parsePitch("C5"));
  });

  it("옥타브 이동", () => {
    let { state, ids, rh, m } = setup();
    const r = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("half"), ids);
    state = apply(state, r);
    state = apply(state, shiftEvent(state.project, r.ok ? r.selectEventId! : "", -12));
    expect(voiceEvents(state).map(describeEv)[0]).toBe("C4:half");
  });
});

describe("박자 변경과 쉼표 정리", () => {
  it("4/4 마디(4분음표+쉼표)를 3/4로 바꾸면 넘치는 쉼표를 지우고 다시 채운다", () => {
    let { state, ids, rh, m } = setup();
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("quarter"), ids));
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:quarter", "r:quarter", "r:quarter"]); // 박 경계 정렬
  });

  it("음표가 넘치는 박자 변경은 거부된다", () => {
    let { state, ids, rh, m } = setup();
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("whole"), ids));
    const r = changeTimeSignature(state.project, m(0), 3, 4, ids);
    expect(r.ok).toBe(true);
    if (r.ok) expect(execute(state, r.commands, "t").ok).toBe(false);
  });
});

describe("spellMidi (가상 건반 철자)", () => {
  it("조표에 있는 음은 조표대로, 없는 검은건반은 조의 방향대로 적는다", async () => {
    const { spellMidi } = await import("../src/ops.js");
    const s = (m: number, f: number) => { const p = spellMidi(m, f); return `${p.step}${["bb", "b", "", "#", "##"][p.alter + 2]}${p.octave}`; };
    expect(s(60, 0)).toBe("C4");
    expect(s(61, 0)).toBe("C#4");
    expect(s(66, 1)).toBe("F#4"); // G장조
    expect(s(70, -1)).toBe("Bb4"); // F장조
    expect(s(61, -2)).toBe("Db4"); // B♭장조: 조표 밖 검은건반은 ♭
    expect(s(71, -7)).toBe("Cb5"); // C♭장조: B 자리 = C♭5
    expect(s(64, 6)).toBe("E4"); // F♯장조: E#은 F 자리, E4는 제자리 E
  });
});
