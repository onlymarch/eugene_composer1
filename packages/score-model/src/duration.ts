import { type Fraction, frac, mul } from "./fraction.js";

/**
 * 기보상의 음표 종류. 실제 점유 시간은 durationLength()로 계산한다.
 * 기보 정보(무슨 음표로 그리는가)와 시간 정보(얼마나 차지하는가)를 함께 보존해야
 * 렌더링·MusicXML 내보내기에서 표기가 바뀌지 않는다.
 */
export const NOTE_VALUES = [
  "breve",
  "whole",
  "half",
  "quarter",
  "eighth",
  "16th",
  "32nd",
  "64th",
  "128th",
] as const;
export type NoteValue = (typeof NOTE_VALUES)[number];

const BASE_LENGTH: Record<NoteValue, Fraction> = {
  breve: frac(2),
  whole: frac(1),
  half: frac(1, 2),
  quarter: frac(1, 4),
  eighth: frac(1, 8),
  "16th": frac(1, 16),
  "32nd": frac(1, 32),
  "64th": frac(1, 64),
  "128th": frac(1, 128),
};

/** 잇단음표 비율: actual개의 음표가 normal개의 시간을 차지한다. 셋잇단음표 = 3:2. */
export interface TupletRatio {
  actual: number;
  normal: number;
}

export interface Duration {
  value: NoteValue;
  /** 점의 개수 (0~3). */
  dots: number;
  /** 잇단음표에 속하면 비율. 중첩 잇단음표는 향후 확장 대상이다. */
  tuplet?: TupletRatio;
}

export const MAX_DOTS = 3;

export function baseLength(value: NoteValue): Fraction {
  return BASE_LENGTH[value];
}

/** 실제 점유 시간 (온음표 = 1). */
export function durationLength(d: Duration): Fraction {
  if (!Number.isInteger(d.dots) || d.dots < 0 || d.dots > MAX_DOTS) {
    throw new RangeError(`Invalid dot count: ${d.dots}`);
  }
  // 점 k개: base × (2 − 1/2^k)
  const p = 2 ** d.dots;
  let len = mul(BASE_LENGTH[d.value], frac(2 * p - 1, p));
  if (d.tuplet) {
    const { actual, normal } = d.tuplet;
    if (!Number.isInteger(actual) || !Number.isInteger(normal) || actual <= 0 || normal <= 0) {
      throw new RangeError(`Invalid tuplet ratio ${actual}:${normal}`);
    }
    len = mul(len, frac(normal, actual));
  }
  return len;
}

export const dur = (value: NoteValue, dots = 0, tuplet?: TupletRatio): Duration =>
  tuplet ? { value, dots, tuplet } : { value, dots };
