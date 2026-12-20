import { cmp } from "./fraction.js";
import { keySignatureAlter } from "./pitch.js";
import { buildTimeline, type Timeline, writtenKeyFifths } from "./timeline.js";
import type { ChordEvent, Id, Part, Project, Staff } from "./types.js";

/** 화면에 표시할 임시표. null = 표시하지 않음. */
export type AccidentalSign =
  | "natural"
  | "sharp"
  | "flat"
  | "double-sharp"
  | "double-flat";

const SIGN_BY_ALTER: Record<number, AccidentalSign> = {
  0: "natural",
  1: "sharp",
  [-1]: "flat",
  2: "double-sharp",
  [-2]: "double-flat",
};

/**
 * 한 오선·한 마디의 임시표 표시를 계산한다.
 *
 * 규칙 (일반적인 서양 기보 관습):
 *  1. 기본값은 해당 마디에 적용되는 조표(이조 악기는 기보 조표)다.
 *  2. 임시표는 같은 마디, 같은 오선, 같은 음이름·옥타브에서 마디 끝까지 효력을 가진다.
 *     성부가 달라도 같은 오선이면 효력을 공유한다.
 *  3. 마디선을 넘으면 효력이 사라진다.
 *  4. 현재 효력과 다른 변화량이면 임시표(제자리표 포함)를 표시한다.
 *
 * 붙임줄로 마디를 넘어 이어진 음의 임시표 생략은 아직 처리하지 않는다 (M3 범위).
 */
export function accidentalsForMeasure(
  project: Project,
  part: Part,
  staff: Staff,
  measureId: Id,
  tl: Timeline = buildTimeline(project),
): Map<Id, AccidentalSign | null> {
  const index = tl.measureIndex.get(measureId);
  if (index === undefined) throw new RangeError(`Unknown measure ${measureId}`);
  const fifths = writtenKeyFifths(tl.keySignatureAt(index).fifths, part);

  const chords: ChordEvent[] = [];
  for (const v of staff.voices) {
    for (const e of v.events) {
      if (e.kind === "chord" && e.position.measureId === measureId) chords.push(e);
    }
  }
  chords.sort((a, b) => cmp(a.position.offset, b.position.offset));

  const state = new Map<string, number>();
  const result = new Map<Id, AccidentalSign | null>();
  for (const c of chords) {
    for (const n of c.notes) {
      const key = `${n.pitch.step}${n.pitch.octave}`;
      const current = state.get(key) ?? keySignatureAlter(fifths, n.pitch.step);
      if (n.pitch.alter !== current || n.forceAccidental) {
        result.set(n.id, SIGN_BY_ALTER[n.pitch.alter] ?? null);
        state.set(key, n.pitch.alter);
      } else {
        result.set(n.id, null);
      }
    }
  }
  return result;
}
