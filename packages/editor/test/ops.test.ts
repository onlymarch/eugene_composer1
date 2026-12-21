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
  shiftEvents,
  notateLength,
  createTuplet,
  removeTuplet,
  changeTupletSpan,
  moveToVoice,
  setBeamMode,
  voiceForStaff,
  toggleTie,
  toggleEventMark,
  addRangeMark,
  setDynamic,
  addText,
  clearMarks,
  marksInSelection,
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
  `${e.kind === "rest" ? "r" : e.notes.map((n) => `${n.pitch.step}${n.pitch.alter === 1 ? "#" : n.pitch.alter === -1 ? "b" : ""}${n.pitch.octave}`).join("+")}:${e.duration.value}${".".repeat(e.duration.dots)}${e.kind === "chord" && e.notes.some((n) => n.tieToNext) ? "~" : ""}`;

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

  it("마디 남은 길이보다 긴 음표는 다음 마디로 나누어 붙임줄로 잇는다", () => {
    let { state, ids, rh, m } = setup(1);
    const r = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(3, 4) }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("half"), ids);
    state = apply(state, r);
    expect(state.project.measures).toHaveLength(2); // 마디가 추가됨
    expect(voiceEvents(state).map(describeEv)).toEqual(["r:half", "r:quarter", "C5:quarter~", "C5:quarter", "r:quarter", "r:half"]);
    expect(r.ok && r.cursor).toEqual({ voiceId: rh, measureId: state.project.measures[1]!.id, offset: frac(1, 4) });
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("마디를 넘는 쉼표는 붙임줄 없이 나눈다", () => {
    let { state, ids, rh, m } = setup(2);
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("half", 1), ids));
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(1), offset: frac(1, 4) }, { kind: "chord", pitches: [parsePitch("D5")] }, dur("quarter"), ids));
    // 3/4 위치에 2분쉼표: 1/4는 1마디, 1/4는 2마디 (2마디의 D5를 덮어씀)
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(3, 4) }, { kind: "rest" }, dur("half"), ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half.", "r:quarter", "r:quarter", "D5:quarter", "r:half"]);
  });

  it("잇단음표는 마디선을 넘겨 나누지 않고 거부한다", () => {
    const { state, ids, rh, m } = setup();
    const r = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(7, 8) }, { kind: "rest" }, dur("quarter", 0, { actual: 3, normal: 2 }), ids);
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

  it("음표가 넘치는 박자 변경은 새 마디선에 맞춰 다시 배치한다(재마디화)", () => {
    let { state, ids, rh, m } = setup(2);
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("whole"), ids));
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(1), offset: ZERO }, { kind: "chord", pitches: [parsePitch("D5")] }, dur("whole"), ids));
    const before = state.project.parts[0]!.staves[0]!.voices[0]!.events.find((e) => e.kind === "chord")!.id;
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    // 4/4 두 마디(온음표 2개) = 3/4 세 마디 남짓: C5 3/4 | C5 1/4 + D5 2/4 | D5 2/4 + 쉼표
    expect(state.project.measures).toHaveLength(3);
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half.~", "C5:quarter", "D5:half~", "D5:half", "r:quarter"]);
    expect(voiceEvents(state)[0]!.id).toBe(before); // 첫 조각은 원래 ID 유지
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("박자를 되돌리면(3/4 → 4/4) 붙임줄로 나뉜 음은 나뉜 채 다시 배치된다", () => {
    let { state, ids, rh, m } = setup(1);
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("whole"), ids));
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    state = apply(state, changeTimeSignature(state.project, m(0), 4, 4, ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half.~", "C5:quarter"]);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("뒤쪽 박자표가 있는 구간은 그 앞까지만 다시 배치하고 모자라면 그 앞에 마디를 넣는다", () => {
    let { state, ids, rh, m } = setup(3);
    state = apply(state, changeTimeSignature(state.project, m(2), 2, 4, ids));
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(1), offset: ZERO }, { kind: "chord", pitches: [parsePitch("E5")] }, dur("whole"), ids));
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(2), offset: ZERO }, { kind: "chord", pitches: [parsePitch("G5")] }, dur("half"), ids));
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    // G5 입력으로 끝에 마디 하나가 이미 붙어 4마디. 구간 = 1~2마디(8/4) → 3/4 마디 3개 필요 → 5마디.
    expect(state.project.measures).toHaveLength(5);
    expect(state.project.timeline.timeSignatures.find((t) => t.measureId === m(2))!.numerator).toBe(2);
    expect(state.project.measures.findIndex((x) => x.id === m(2))).toBe(3);
    const ev = voiceEvents(state).map(describeEv);
    expect(ev.slice(-1)).toEqual(["G5:half"]);
    expect(ev.filter((x) => x.startsWith("E5"))).toEqual(["E5:half~", "E5:half"]); // 절대 위치 1 = 3/4 마디 2의 1/4 지점
  });
});

describe("붙임줄 (T)", () => {
  it("다음 음이 같은 음이면 붙임줄만 단다. 다시 누르면 끈다", () => {
    let { state, ids, rh, m } = setup();
    const r1 = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5"), parsePitch("E5")] }, dur("half"), ids);
    state = apply(state, r1);
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 2) }, { kind: "chord", pitches: [parsePitch("E5")] }, dur("half"), ids));
    const id = r1.ok ? r1.selectEventId! : "";
    state = apply(state, toggleTie(state.project, id, null, dur("quarter"), ids));
    const first = () => voiceEvents(state)[0] as Extract<VoiceEvent, { kind: "chord" }>;
    expect(first().notes.map((n) => !!n.tieToNext)).toEqual([false, true]); // E5만 연결
    expect(voiceEvents(state)).toHaveLength(2);
    state = apply(state, toggleTie(state.project, id, null, dur("quarter"), ids));
    expect(first().notes.map((n) => !!n.tieToNext)).toEqual([false, false]);
  });

  it("다음이 쉼표면 같은 음을 입력 길이로 넣고 잇는다. 마디 끝이면 다음 마디에 넣는다", () => {
    let { state, ids, rh, m } = setup(1);
    const r1 = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 2) }, { kind: "chord", pitches: [parsePitch("G4")] }, dur("half"), ids);
    state = apply(state, r1);
    const r2 = toggleTie(state.project, r1.ok ? r1.selectEventId! : "", null, dur("quarter"), ids);
    state = apply(state, r2);
    expect(voiceEvents(state).map(describeEv)).toEqual(["r:half", "G4:half~", "G4:quarter", "r:quarter", "r:half"]);
    expect(r2.ok && r2.cursor!.offset).toEqual(frac(1, 4));
  });

  it("붙임줄 뒤 음의 음높이를 바꾸거나 지우면 붙임줄이 정리된다", () => {
    let { state, ids, rh, m } = setup();
    const r1 = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("half"), ids);
    state = apply(state, r1);
    const r2 = toggleTie(state.project, r1.ok ? r1.selectEventId! : "", null, dur("half"), ids);
    state = apply(state, r2);
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half~", "C5:half"]);
    state = apply(state, shiftEvent(state.project, r2.ok ? r2.selectEventId! : "", 1));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half", "C#5:half"]);
    state = apply(state, toggleTie(state.project, r1.ok ? r1.selectEventId! : "", null, dur("half"), ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:half~", "C5:half"]); // C#5를 덮어씀
    // 이어진 두 음을 함께 옮기면 붙임줄이 유지된다.
    state = apply(state, shiftEvents(state.project, voiceEvents(state).map((e) => e.id), 2));
    expect(voiceEvents(state).map(describeEv)).toEqual(["D5:half~", "D5:half"]);
    state = apply(state, deleteEvent(state.project, voiceEvents(state)[1]!.id, ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["D5:half", "r:half"]);
  });
});

describe("길이 나누기", () => {
  it("기보 가능한 길이로 나눈다", () => {
    const show = (l: ReturnType<typeof frac>) => notateLength(l)?.map((d) => d.value + ".".repeat(d.dots)).join("+");
    expect(show(frac(3, 4))).toBe("half.");
    expect(show(frac(5, 8))).toBe("half+eighth");
    expect(show(frac(7, 16))).toBe("quarter..");
    expect(notateLength(frac(1, 3))).toBeNull();
  });

  it("길이 변경이 마디선을 넘으면 다음 마디로 나누어 잇는다", () => {
    let { state, ids, rh, m } = setup(2);
    const r = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 2) }, { kind: "chord", pitches: [parsePitch("A4")] }, dur("quarter"), ids);
    state = apply(state, r);
    state = apply(state, changeDuration(state.project, r.ok ? r.selectEventId! : "", dur("whole"), ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["r:half", "A4:half~", "A4:half", "r:half"]);
  });
});

describe("잇단음표·겹점", () => {
  const tup = (e: VoiceEvent) => (e.duration.tuplet ? `(${e.duration.tuplet.actual}:${e.duration.tuplet.normal})` : "");
  const show = (s: EditorState) => voiceEvents(s).map((e) => describeEv(e) + tup(e));

  it("4분음표 길이 + 3:2 → 8분 셋잇단 쉼표 3개, 이어 입력하면 하나씩 채워지고 다음 박으로 넘어간다", () => {
    let { state, ids, rh, m } = setup();
    const c0: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    const r = createTuplet(state.project, c0, dur("quarter"), { actual: 3, normal: 2 }, ids);
    state = apply(state, r);
    expect(show(state)).toEqual(["r:eighth(3:2)", "r:eighth(3:2)", "r:eighth(3:2)", "r:quarter", "r:half"]);
    let cur = r.ok ? r.cursor! : c0;
    for (const p of ["C5", "D5", "E5", "F5"]) {
      const x = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch(p)] }, dur("quarter"), ids);
      state = apply(state, x);
      if (x.ok) cur = x.cursor!;
    }
    expect(show(state)).toEqual(["C5:eighth(3:2)", "D5:eighth(3:2)", "E5:eighth(3:2)", "F5:quarter", "r:half"]);
    expect(new Set(voiceEvents(state).slice(0, 3).map((e) => e.tupletGroupId)).size).toBe(1);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("다섯잇단(5:4)·여섯잇단(6:4)·두잇단(2:3)", () => {
    let { state, ids, rh, m } = setup();
    state = apply(state, createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, dur("quarter"), { actual: 5, normal: 4 }, ids));
    state = apply(state, createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 4) }, dur("quarter"), { actual: 6, normal: 4 }, ids));
    state = apply(state, createTuplet(state.project, { voiceId: rh, measureId: m(1), offset: ZERO }, dur("quarter", 1), { actual: 2, normal: 3 }, ids));
    const s = show(state);
    expect(s.filter((x) => x.endsWith("(5:4)"))).toEqual(Array(5).fill("r:16th(5:4)"));
    expect(s.filter((x) => x.endsWith("(6:4)"))).toEqual(Array(6).fill("r:16th(6:4)"));
    expect(s.filter((x) => x.endsWith("(2:3)"))).toEqual(Array(2).fill("r:eighth(2:3)"));
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("만들 수 없는 길이·마디선을 넘는 잇단음표는 거부하고, 구성원 길이 변경도 거부한다", () => {
    let { state, ids, rh, m } = setup();
    expect(createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, dur("quarter", 1), { actual: 3, normal: 2 }, ids).ok).toBe(false);
    expect(createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: frac(7, 8) }, dur("quarter"), { actual: 3, normal: 2 }, ids).ok).toBe(false);
    const r = createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, dur("quarter"), { actual: 3, normal: 2 }, ids);
    state = apply(state, r);
    expect(changeDuration(state.project, r.ok ? r.selectEventId! : "", dur("quarter"), ids).ok).toBe(false);
  });

  it("잇단음표 지우기: 묶음 전체가 일반 쉼표로 바뀐다", () => {
    let { state, ids, rh, m } = setup();
    const r = createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: frac(1, 4) }, dur("quarter"), { actual: 3, normal: 2 }, ids);
    state = apply(state, r);
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("G4")] }, dur("quarter"), ids));
    state = apply(state, removeTuplet(state.project, voiceEvents(state)[2]!.id, ids));
    expect(show(state)).toEqual(["G4:quarter", "r:quarter", "r:half"]);
  });

  it("겹점: 겹점4분 = 7/16, 마디 합계 유지", () => {
    let { state, ids, rh, m } = setup();
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("A4")] }, dur("quarter", 2), ids));
    expect(show(state)).toEqual(["A4:quarter..", "r:16th", "r:half"]);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });
});

describe("성부", () => {
  it("성부 2를 만들어 입력하면 성부 1과 따로 쉼표가 채워지고, 성부 2가 빈 마디에는 쉼표가 없다", async () => {
    const { voiceForStaff } = await import("../src/ops.js");
    let { state, ids, rh, m } = setup();
    state = apply(state, enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("E5")] }, dur("whole"), ids));
    const staffId = state.project.parts[0]!.staves[0]!.id;
    const v = voiceForStaff(state.project, staffId, 2, ids)!;
    expect(v.commands).toHaveLength(1);
    state = apply(state, { ok: true, commands: v.commands });
    expect(voiceForStaff(state.project, staffId, 2, ids)!.commands).toHaveLength(0);
    state = apply(state, enterAtCursor(state.project, { voiceId: v.voiceId, measureId: m(0), offset: frac(1, 4) }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("quarter"), ids));
    const v2 = state.project.parts[0]!.staves[0]!.voices.find((x) => x.number === 2)!;
    expect(v2.events.filter((e) => e.position.measureId === m(0)).map((e) => describeEv(e)).sort()).toEqual(["C5:quarter", "r:half", "r:quarter"].sort());
    expect(v2.events.some((e) => e.position.measureId === m(1))).toBe(false);
    expect(voiceEvents(state).map(describeEv)).toEqual(["E5:whole"]);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
    expect(voiceForStaff(state.project, staffId, 5, ids)).toBeNull();
  });
});

describe("M3-a 잔여: 수동 빔·잇단음표 길이·성부 이동", () => {
  const tup = (e: VoiceEvent) => (e.duration.tuplet ? `(${e.duration.tuplet.actual}:${e.duration.tuplet.normal})` : "");
  const eighths = (state: EditorState, ids: ReturnType<typeof sequentialIds>, rh: string, m: (i: number) => string) => {
    let cur: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    for (const p of ["C5", "D5", "E5", "F5"]) {
      const r = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch(p)] }, dur("eighth"), ids);
      state = apply(state, r);
      if (r.ok) cur = r.cursor!;
    }
    return state;
  };
  const groups = async (s: EditorState) => {
    const { beamGroups } = await import("@composer-ai/score-model");
    const evs = voiceEvents(s);
    return beamGroups(evs, frac(1, 4)).map((g) => g.map((id) => describeEv(evs.find((e) => e.id === id)!)));
  };

  it("수동 빔: 박을 넘어 잇기, 중간에서 끊기, 자동으로 되돌리기", async () => {
    let { state, ids, rh, m } = setup();
    state = eighths(state, ids, rh, m);
    expect(await groups(state)).toEqual([["C5:eighth", "D5:eighth"], ["E5:eighth", "F5:eighth"]]);
    const evs = voiceEvents(state).filter((e) => e.kind === "chord");
    state = apply(state, setBeamMode(state.project, evs.map((e) => e.id), "join"));
    expect(await groups(state)).toEqual([["C5:eighth", "D5:eighth", "E5:eighth", "F5:eighth"]]);
    state = apply(state, setBeamMode(state.project, [evs[1]!.id], "break"));
    expect(await groups(state)).toEqual([["D5:eighth", "E5:eighth", "F5:eighth"]]); // C5는 홀로
    state = apply(state, setBeamMode(state.project, evs.map((e) => e.id), "auto"));
    expect(await groups(state)).toEqual([["C5:eighth", "D5:eighth"], ["E5:eighth", "F5:eighth"]]);
  });

  it("잇단음표 묶음 길이: 8분 셋잇단 → 4분 셋잇단(뒤 덮어씀) → 16분 셋잇단(빈 곳 쉼표)", () => {
    let { state, ids, rh, m } = setup();
    const r = createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, dur("quarter"), { actual: 3, normal: 2 }, ids);
    state = apply(state, r);
    let cur = r.ok ? r.cursor! : ({} as Cursor);
    for (const p of ["C5", "D5", "E5", "F5"]) {
      const x = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch(p)] }, dur("quarter"), ids);
      state = apply(state, x);
      if (x.ok) cur = x.cursor!;
    }
    const first = voiceEvents(state)[0]!.id;
    state = apply(state, changeTupletSpan(state.project, first, dur("half"), ids));
    expect(voiceEvents(state).map((e) => describeEv(e) + tup(e))).toEqual(["C5:quarter(3:2)", "D5:quarter(3:2)", "E5:quarter(3:2)", "r:half"]);
    state = apply(state, changeTupletSpan(state.project, first, dur("eighth"), ids));
    expect(voiceEvents(state).map((e) => describeEv(e) + tup(e))).toEqual(["C5:16th(3:2)", "D5:16th(3:2)", "E5:16th(3:2)", "r:eighth", "r:quarter", "r:half"]);
    expect(changeTupletSpan(state.project, first, dur("quarter", 1), ids).ok).toBe(false);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("다른 성부로 옮기기: 원래 자리는 쉼표, 대상 성부가 생기고 다시 1로 되돌리면 성부 2 쉼표는 사라진다", () => {
    let { state, ids, rh, m } = setup();
    state = eighths(state, ids, rh, m);
    const d5 = voiceEvents(state)[1]!.id;
    const r = moveToVoice(state.project, [d5], 2, ids);
    state = apply(state, r);
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:eighth", "r:eighth", "E5:eighth", "F5:eighth", "r:half"]);
    const staff = () => state.project.parts[0]!.staves[0]!;
    const v2 = () => staff().voices.find((v) => v.number === 2)!;
    expect(v2().events.map(describeEv).sort()).toEqual(["D5:eighth", "r:eighth", "r:half", "r:quarter"].sort());
    const moved = r.ok ? r.selectEventId! : "";
    state = apply(state, moveToVoice(state.project, [moved], 1, ids));
    expect(voiceEvents(state).map(describeEv)).toEqual(["C5:eighth", "D5:eighth", "E5:eighth", "F5:eighth", "r:half"]);
    expect(v2().events).toEqual([]);
    expect(voiceForStaff(state.project, staff().id, 2, ids)!.commands).toEqual([]);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("잇단음표는 묶음째 옮긴다", () => {
    let { state, ids, rh, m } = setup();
    const r = createTuplet(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, dur("quarter"), { actual: 3, normal: 2 }, ids);
    state = apply(state, r);
    state = apply(state, enterAtCursor(state.project, r.ok ? r.cursor! : ({} as Cursor), { kind: "chord", pitches: [parsePitch("G4")] }, dur("quarter"), ids));
    state = apply(state, moveToVoice(state.project, [voiceEvents(state)[0]!.id], 2, ids));
    const v2 = state.project.parts[0]!.staves[0]!.voices.find((v) => v.number === 2)!;
    expect(v2.events.filter((e) => e.tupletGroupId).sort((a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d).map((e) => describeEv(e) + tup(e))).toEqual(["G4:eighth(3:2)", "r:eighth(3:2)", "r:eighth(3:2)"]);
    expect(voiceEvents(state).every((e) => !e.tupletGroupId)).toBe(true);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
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

describe("표현 기호 (M3-b)", () => {
  const four = (pitches: string[]) => {
    let { state, ids, rh, m } = setup(2);
    let cur: Cursor = { voiceId: rh, measureId: m(0), offset: ZERO };
    const evIds: string[] = [];
    for (const x of pitches) {
      const r = enterAtCursor(state.project, cur, { kind: "chord", pitches: [parsePitch(x)] }, dur("quarter"), ids);
      if (!r.ok) throw new Error(r.message);
      state = apply(state, r);
      cur = r.cursor!;
      evIds.push(r.selectEventId!);
    }
    return { state, ids, m, evIds };
  };
  const staffMarks = (s: EditorState) => s.project.parts[0]!.staves[0]!.marks ?? [];

  it("아티큘레이션 토글: 모두 있으면 끄고, 배타 묶음(스타카토/스타카티시모)은 서로 바꾼다", () => {
    let { state, evIds } = four(["C5", "D5", "E5", "F5"]);
    state = apply(state, toggleEventMark(state.project, evIds.slice(0, 2), "staccato"));
    expect(voiceEvents(state).slice(0, 2).map((e) => (e.kind === "chord" ? e.marks : null))).toEqual([["staccato"], ["staccato"]]);
    state = apply(state, toggleEventMark(state.project, [evIds[0]!], "staccatissimo"));
    expect((voiceEvents(state)[0] as { marks?: string[] }).marks).toEqual(["staccatissimo"]);
    state = apply(state, toggleEventMark(state.project, [evIds[1]!], "staccato"));
    expect((voiceEvents(state)[1] as { marks?: string[] }).marks).toBeUndefined();
  });

  it("음표 기호는 길이 변경(마디 넘김 분할) 뒤에도 첫 조각에 남는다", () => {
    let { state, ids, evIds } = four(["C5", "D5", "E5", "F5"]);
    state = apply(state, toggleEventMark(state.project, [evIds[3]!], "accent"));
    state = apply(state, changeDuration(state.project, evIds[3]!, dur("half"), ids));
    const ev = voiceEvents(state).filter((e) => e.kind === "chord");
    expect(ev.map(describeEv).slice(3)).toEqual(["F5:quarter~", "F5:quarter"]);
    expect(ev.map((e) => (e.kind === "chord" ? e.marks ?? [] : [])).slice(3)).toEqual([["accent"], []]);
  });

  it("이음줄: 한 성부의 두 음 이상, 끝은 마지막 음의 시작", () => {
    let { state, ids, evIds } = four(["C5", "D5", "E5", "F5"]);
    expect(addRangeMark(state.project, [evIds[0]!], { kind: "slur" }, ids).ok).toBe(false);
    state = apply(state, addRangeMark(state.project, evIds.slice(0, 3), { kind: "slur" }, ids));
    const sl = staffMarks(state)[0]!;
    expect(sl.kind).toBe("slur");
    if (sl.kind === "slur") expect(sl.end.offset).toEqual(frac(1, 2));
    expect(validateProject(state.project).filter((i) => i.severity === "error" || i.severity === "warning")).toEqual([]);
  });

  it("헤어핀·페달·옥타브 선은 선택의 시작~끝나는 시점, 셈여림은 같은 위치면 바꾼다", () => {
    let { state, ids, evIds } = four(["C5", "D5", "E5", "F5"]);
    state = apply(state, addRangeMark(state.project, evIds, { kind: "hairpin", type: "crescendo" }, ids));
    const h = staffMarks(state)[0]!;
    if (h.kind === "hairpin") expect(h.end.offset).toEqual(frac(1)); // 마디 끝
    state = apply(state, setDynamic(state.project, [evIds[0]!], "p", ids));
    state = apply(state, setDynamic(state.project, [evIds[0]!], "mf", ids));
    const dyn = staffMarks(state).filter((x) => x.kind === "dynamic");
    expect(dyn).toHaveLength(1);
    expect(dyn[0]!.kind === "dynamic" && dyn[0]!.value).toBe("mf");
    state = apply(state, addText(state.project, [evIds[1]!], "dolce", "above", ids));
    expect(marksInSelection(state.project, [evIds[1]!]).map((x) => x.kind).sort()).toEqual(["hairpin", "text"]);
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("기호 지우기: 선택 범위 안에서 시작하는 오선 기호와 선택 화음의 음표 기호", () => {
    let { state, ids, evIds } = four(["C5", "D5", "E5", "F5"]);
    state = apply(state, setDynamic(state.project, [evIds[0]!], "f", ids));
    state = apply(state, setDynamic(state.project, [evIds[2]!], "p", ids));
    state = apply(state, toggleEventMark(state.project, [evIds[0]!], "tenuto"));
    state = apply(state, clearMarks(state.project, evIds.slice(0, 2)));
    expect(staffMarks(state).map((x) => (x.kind === "dynamic" ? x.value : x.kind))).toEqual(["p"]);
    expect((voiceEvents(state)[0] as { marks?: string[] }).marks).toBeUndefined();
  });

  it("박자 변경(재마디화)에서 오선 기호는 절대 위치를 유지하고, 끝이 마디선에 닿으면 앞 마디 끝에 둔다", () => {
    let { state, ids, m } = setup(2);
    const rh = state.project.parts[0]!.staves[0]!.voices[0]!.id;
    const a = enterAtCursor(state.project, { voiceId: rh, measureId: m(0), offset: ZERO }, { kind: "chord", pitches: [parsePitch("C5")] }, dur("whole"), ids);
    state = apply(state, a);
    const b = enterAtCursor(state.project, { voiceId: rh, measureId: m(1), offset: ZERO }, { kind: "chord", pitches: [parsePitch("D5")] }, dur("half"), ids);
    state = apply(state, b);
    // 절대 위치 1(둘째 마디 시작)의 셈여림, 0~3/2 헤어핀
    state = apply(state, setDynamic(state.project, [b.ok ? b.selectEventId! : ""], "f", ids));
    state = apply(state, addRangeMark(state.project, [a.ok ? a.selectEventId! : "", b.ok ? b.selectEventId! : ""], { kind: "hairpin", type: "crescendo" }, ids));
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    const tl = (x: { measureId: string; offset: { n: number; d: number } }) => {
      const i = state.project.measures.findIndex((mm) => mm.id === x.measureId);
      return i * 0.75 + x.offset.n / x.offset.d;
    };
    const mk = staffMarks(state);
    const dyn = mk.find((x) => x.kind === "dynamic")!;
    const hp = mk.find((x) => x.kind === "hairpin")!;
    if (dyn.kind === "dynamic") expect(tl(dyn.position)).toBe(1);
    if (hp.kind === "hairpin") {
      expect(tl(hp.start)).toBe(0);
      expect(tl(hp.end)).toBe(1.5);
      expect(hp.end.offset).toEqual(frac(3, 4)); // 마디선 위 끝 → 둘째 3/4 마디의 끝
    }
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });

  it("박자 변경에서 구간 안 템포·중간 음자리표도 절대 위치를 유지한다", () => {
    let { state, ids, m } = setup(2);
    const staffId = state.project.parts[0]!.staves[1]!.id;
    const cmds = [
      { type: "setTempo" as const, id: "tp", position: { measureId: m(1), offset: ZERO }, bpm: 60, beatUnit: frac(1, 4) },
      { type: "setClef" as const, id: "cl", staffId, position: { measureId: m(1), offset: frac(1, 2) }, clef: { sign: "G" as const, line: 2, octaveChange: 0 } },
    ];
    state = apply(state, { ok: true, commands: cmds });
    state = apply(state, changeTimeSignature(state.project, m(0), 3, 4, ids));
    const idx = (id: string) => state.project.measures.findIndex((x) => x.id === id);
    const t = state.project.timeline.tempos.find((x) => x.id === "tp")!;
    expect([idx(t.position.measureId), t.position.offset]).toEqual([1, frac(1, 4)]);
    const c = state.project.parts[0]!.staves[1]!.clefs.find((x) => x.id === "cl")!;
    expect([idx(c.position.measureId), c.position.offset]).toEqual([2, ZERO]); // 절대 위치 3/2 = 셋째 3/4 마디 시작
    expect(validateProject(state.project).filter((i) => i.severity === "error")).toEqual([]);
  });
});
