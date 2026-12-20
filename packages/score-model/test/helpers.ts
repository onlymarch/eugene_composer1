import {
  type Command,
  createEditorState,
  createPart,
  createProject,
  dur,
  type EditorState,
  execute,
  type Fraction,
  frac,
  type Id,
  type NoteValue,
  parsePitch,
  type Project,
  sequentialIds,
  type VoiceEvent,
} from "../src/index.js";

export const FIXED_NOW = () => "2026-12-20T00:00:00.000Z";

/** 피아노 1파트(대보표) + 지정 마디 수의 프로젝트. */
export function pianoProject(measures = 4, time = { numerator: 4, denominator: 4 }) {
  const ids = sequentialIds("t");
  const project = createProject({ title: "Test", measures, time, ids, now: FIXED_NOW });
  const piano = createPart("piano", project.measures[0]!.id, ids);
  project.parts.push(piano);
  const rh = piano.staves[0]!;
  const lh = piano.staves[1]!;
  return {
    project,
    ids,
    piano,
    rh,
    lh,
    rhVoice: rh.voices[0]!.id,
    lhVoice: lh.voices[0]!.id,
    m: (i: number) => project.measures[i]!.id,
  };
}

export function chord(
  ids: () => Id,
  measureId: Id,
  offset: Fraction,
  value: NoteValue,
  pitches: string[],
  dots = 0,
): VoiceEvent {
  return {
    id: ids(),
    kind: "chord",
    position: { measureId, offset },
    duration: dur(value, dots),
    notes: pitches.map((p) => ({ id: ids(), pitch: parsePitch(p) })),
  };
}

export function rest(ids: () => Id, measureId: Id, offset: Fraction, value: NoteValue): VoiceEvent {
  return { id: ids(), kind: "rest", position: { measureId, offset }, duration: dur(value) };
}

/** 성공을 기대하는 실행. 실패하면 오류 내용을 담아 예외를 던진다. */
export function run(state: EditorState, commands: Command[], label = "test"): EditorState {
  const r = execute(state, commands, label, FIXED_NOW);
  if (!r.ok) throw new Error(`execute failed: ${JSON.stringify(r.errors)}`);
  return r.state;
}

export const q = (i: number) => frac(i, 4); // i번째 4분음표 위치
export { createEditorState, frac };
export type { Project };
