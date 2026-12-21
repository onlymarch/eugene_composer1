import { describe, expect, it } from "vitest";
import {
  buildPerformance,
  createEditorState,
  createPart,
  createProject,
  dur,
  type EditorState,
  execute,
  parsePitch,
  parseProject,
  sequentialIds,
  serializeProject,
  writtenKeyFifths,
  ZERO,
} from "@composer-ai/score-model";
import { addPitchToEvent, type EditResult, enterAtCursor, setAlter, shiftEvent, shiftEvents } from "../src/index.js";

function setup() {
  const ids = sequentialIds("p");
  const project = createProject({ measures: 1, keyFifths: 3, ids, now: () => "t" });
  project.parts.push(createPart("snare-drum", project.measures[0]!.id, ids));
  project.parts.push(createPart("flute", project.measures[0]!.id, ids));
  const sd = project.parts[0]!.staves[0]!.voices[0]!.id;
  const fl = project.parts[1]!.staves[0]!.voices[0]!.id;
  return { state: createEditorState(project), ids, sd, fl, m0: project.measures[0]!.id };
}
function apply(s: EditorState, r: EditResult): EditorState {
  if (!r.ok) throw new Error(r.message);
  const x = execute(s, r.commands, "t", () => "t");
  if (!x.ok) throw new Error(JSON.stringify(x.errors));
  return x.state;
}
const firstChord = (s: EditorState, part: number) => {
  const e = s.project.parts[part]!.staves[0]!.voices[0]!.events.find((x) => x.kind === "chord");
  if (e?.kind !== "chord") throw new Error("no chord");
  return e;
};

describe("음높이 없는 타악기 (M3 잔여)", () => {
  it("어떤 음을 넣어도 악기의 표시 위치(줄 위 = E4, 변화량 0) 한 음이 된다", () => {
    const { state, ids, sd, m0 } = setup();
    const r = enterAtCursor(state.project, { voiceId: sd, measureId: m0, offset: ZERO }, { kind: "chord", pitches: [parsePitch("F#3"), parsePitch("A4")] }, dur("quarter"), ids);
    const s = apply(state, r);
    expect(firstChord(s, 0).notes.map((n) => n.pitch)).toEqual([{ step: "E", alter: 0, octave: 4 }]);
  });

  it("화음 만들기·반음 이동·임시표는 거부하거나 타악기 음을 건너뛴다", () => {
    const { state, ids, sd, fl, m0 } = setup();
    let s = apply(state, enterAtCursor(state.project, { voiceId: sd, measureId: m0, offset: ZERO }, { kind: "chord", pitches: [parsePitch("E4")] }, dur("quarter"), ids));
    s = apply(s, enterAtCursor(s.project, { voiceId: fl, measureId: m0, offset: ZERO }, { kind: "chord", pitches: [parsePitch("E5")] }, dur("quarter"), ids));
    const snare = firstChord(s, 0).id;
    const flute = firstChord(s, 1).id;
    expect(addPitchToEvent(s.project, snare, parsePitch("E5"), ids).ok).toBe(false);
    expect(shiftEvent(s.project, snare, 1).ok).toBe(false);
    expect(setAlter(s.project, snare, 1).ok).toBe(false);
    s = apply(s, shiftEvents(s.project, [snare, flute], 2));
    expect(firstChord(s, 0).notes[0]!.pitch).toEqual({ step: "E", alter: 0, octave: 4 });
    expect(firstChord(s, 1).notes[0]!.pitch.step).toBe("F");
  });

  it("조표는 0, 재생은 GM 타악기 키(스네어 38), 저장·불러오기에서 unpitched가 유지된다", () => {
    const { state, ids, sd, m0 } = setup();
    const s = apply(state, enterAtCursor(state.project, { voiceId: sd, measureId: m0, offset: ZERO }, { kind: "chord", pitches: [parsePitch("E4")] }, dur("quarter"), ids));
    expect(writtenKeyFifths(3, s.project.parts[0]!)).toBe(0);
    expect(buildPerformance(s.project).map((n) => n.midi)).toEqual([38]);
    const back = parseProject(serializeProject(s.project));
    expect(back.project.parts[0]!.instrument.unpitched).toEqual({ midiKey: 38, display: { step: "E", octave: 4 } });
  });
});
