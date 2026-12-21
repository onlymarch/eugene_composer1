import { durationLength, type NoteValue } from "./duration.js";
import { add, cmp, div, eq, type Fraction, frac } from "./fraction.js";
import type { Id, TimeSignatureEvent, VoiceEvent } from "./types.js";

/**
 * 빔(beam) 묶음 계산. 렌더러와 MusicXML 내보내기가 같은 규칙을 쓰도록 모델 패키지에 둔다.
 *
 * 기본 규칙 (일반 사보 관습의 단순화):
 *  - 박 단위 안에서만 묶는다. 단순 박자(x/2, x/4)는 4분음표, 복합 박자(6/8, 9/8, 12/8)는 점4분음표.
 *  - 8분음표 이하의 연속된 음표만 묶고, 쉼표는 빔을 끊는다.
 *  - 2개 이상일 때만 빔을 만든다.
 *  - 잇단음표 묶음은 박 경계와 상관없이 묶음 안에서만 묶는다(묶음 밖 음표와는 빔을 잇지 않는다).
 *  - 수동 지정(이벤트 beam 속성)이 자동 규칙보다 우선한다:
 *    "break"는 앞 음표와 끊고, "join"은 박 경계·잇단음표 경계여도 바로 앞 음표와 잇는다.
 *    쉼표나 4분음표 이상, 시간상 떨어진 음표와는 지정해도 잇지 않는다.
 */
export function beatGroupLength(ts: Pick<TimeSignatureEvent, "numerator" | "denominator">): Fraction {
  if (ts.denominator === 8 && ts.numerator % 3 === 0 && ts.numerator > 3) return frac(3, 8);
  return frac(1, 4);
}

const BEAM_COUNT: Partial<Record<NoteValue, number>> = {
  eighth: 1,
  "16th": 2,
  "32nd": 3,
  "64th": 4,
  "128th": 5,
};

export const beamCount = (v: NoteValue) => BEAM_COUNT[v] ?? 0;

/** 한 성부·한 마디의 이벤트(아무 순서) → 빔 그룹 목록(이벤트 ID 배열). */
export function beamGroups(events: readonly VoiceEvent[], beatGroup: Fraction): Id[][] {
  const sorted = [...events].sort((a, b) => cmp(a.position.offset, b.position.offset));
  const groups: Id[][] = [];
  let run: VoiceEvent[] = [];
  let runKey = "";
  let runEnd: Fraction | null = null;
  const flush = () => {
    if (run.length >= 2) groups.push(run.map((e) => e.id));
    run = [];
    runEnd = null;
  };
  for (const e of sorted) {
    const beamable = e.kind === "chord" && beamCount(e.duration.value) > 0;
    const q = div(e.position.offset, beatGroup);
    const key = e.tupletGroupId ? `t:${e.tupletGroupId}` : `b:${Math.floor(q.n / q.d)}`;
    const end = add(e.position.offset, durationLength(e.duration));
    // 끝이 박 경계를 넘으면(예: 6/8 첫 박의 셋째 8분음표 다음 16분) 다음 박과 묶지 않는다.
    const contiguous = !!runEnd && eq(runEnd, e.position.offset);
    const sameGroup = e.beam === "join" ? true : e.beam === "break" ? false : key === runKey;
    if (!beamable || !sameGroup || !contiguous) flush();
    if (beamable) {
      run.push(e);
      runKey = key;
      runEnd = end;
    }
  }
  flush();
  return groups;
}

export type BeamState = "begin" | "continue" | "end" | "forward hook" | "backward hook";

/**
 * 빔 그룹 안 각 이벤트의 단계별 상태 (MusicXML <beam number="L">와 같은 표현).
 * 결과[i][L-1] = i번째 이벤트의 L단계 빔 상태, 해당 없으면 undefined.
 */
export function beamStates(group: readonly VoiceEvent[]): (BeamState | undefined)[][] {
  const counts = group.map((e) => beamCount(e.duration.value));
  const max = Math.max(...counts);
  const out: (BeamState | undefined)[][] = group.map(() => []);
  for (let level = 1; level <= max; level++) {
    let i = 0;
    while (i < group.length) {
      if (counts[i]! < level) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < group.length && counts[j + 1]! >= level) j++;
      if (level === 1 || j > i) {
        for (let k = i; k <= j; k++) out[k]![level - 1] = k === i ? "begin" : k === j ? "end" : "continue";
      } else {
        out[i]![level - 1] = i === 0 ? "forward hook" : "backward hook";
      }
      i = j + 1;
    }
  }
  return out;
}
