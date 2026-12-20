import { type Pitch, diatonicNumber } from "./pitch.js";

/**
 * 음자리표. MusicXML <clef>와 같은 구성(sign, line, octave-change)을 사용한다.
 * line은 아래에서부터 센 오선 번호(1~5)다.
 */
export interface Clef {
  sign: "G" | "F" | "C" | "percussion";
  line: number;
  /** 8vb 높은음자리표(테너 성부 등) = -1. */
  octaveChange: number;
}

export const CLEFS = {
  treble: { sign: "G", line: 2, octaveChange: 0 },
  treble8vb: { sign: "G", line: 2, octaveChange: -1 },
  bass: { sign: "F", line: 4, octaveChange: 0 },
  alto: { sign: "C", line: 3, octaveChange: 0 },
  tenor: { sign: "C", line: 4, octaveChange: 0 },
  percussion: { sign: "percussion", line: 3, octaveChange: 0 },
} as const satisfies Record<string, Clef>;

const SIGN_REFERENCE = {
  G: { step: "G", octave: 4 },
  F: { step: "F", octave: 3 },
  C: { step: "C", octave: 4 },
} as const;

/**
 * 오선 위 세로 위치. 맨 아래 줄 = 0, 맨 아래 칸 = 1, 둘째 줄 = 2 … 맨 위 줄 = 8.
 * 음수와 8 초과는 덧줄 영역이다. 렌더러와 클릭 입력(좌표→음높이)이 공유한다.
 */
export function staffPosition(p: Pick<Pitch, "step" | "octave">, clef: Clef): number {
  if (clef.sign === "percussion") {
    // 타악기 오선은 음높이가 아닌 악기 매핑으로 위치를 정한다. 기본값은 높은음자리표 배치.
    return staffPosition(p, { sign: "G", line: 2, octaveChange: 0 });
  }
  const ref = SIGN_REFERENCE[clef.sign];
  const refDn = diatonicNumber(ref) + clef.octaveChange * 7;
  return diatonicNumber(p) - refDn + (clef.line - 1) * 2;
}

/** staffPosition의 역함수: 오선 위치 → 음이름·옥타브 (변화량은 별도 결정). */
export function pitchAtStaffPosition(
  position: number,
  clef: Clef,
): Pick<Pitch, "step" | "octave"> {
  const c = clef.sign === "percussion" ? CLEFS.treble : clef;
  const ref = SIGN_REFERENCE[c.sign as "G" | "F" | "C"];
  const dn = diatonicNumber(ref) + c.octaveChange * 7 + position - (c.line - 1) * 2;
  const octave = Math.floor(dn / 7);
  const step = (["C", "D", "E", "F", "G", "A", "B"] as const)[((dn % 7) + 7) % 7]!;
  return { step, octave };
}
