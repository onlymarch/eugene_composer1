/**
 * 음높이. 음이름(step)·변화량(alter)·옥타브로 저장해 철자(C#과 D♭ 구분)를 보존한다.
 * 옥타브는 과학적 음높이 표기를 따른다 (가온 C = C4 = MIDI 60).
 */
export const STEPS = ["C", "D", "E", "F", "G", "A", "B"] as const;
export type Step = (typeof STEPS)[number];

export interface Pitch {
  step: Step;
  /** -2(겹내림) ~ +2(겹올림). 0 = 제자리. */
  alter: number;
  octave: number;
}

const STEP_SEMITONE: Record<Step, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export const stepIndex = (s: Step) => STEPS.indexOf(s);

/** 옥타브와 음이름을 하나의 정수로 표현한 온음계 번호 (C4 = 28). */
export function diatonicNumber(p: Pick<Pitch, "step" | "octave">): number {
  return p.octave * 7 + stepIndex(p.step);
}

export function toMidi(p: Pitch): number {
  return (p.octave + 1) * 12 + STEP_SEMITONE[p.step] + p.alter;
}

/**
 * 음정. diatonic은 음이름 단계 차, chromatic은 반음 수.
 * 예: 장2도 위 = { diatonic: 1, chromatic: 2 }, 완전5도 아래 = { diatonic: -4, chromatic: -7 }.
 * MusicXML <transpose>와 같은 표현이다.
 */
export interface Interval {
  diatonic: number;
  chromatic: number;
}

/** 철자를 유지하며 음정만큼 이동한다. alter가 ±2를 넘으면 RangeError. */
export function transposePitch(p: Pitch, iv: Interval): Pitch {
  const dn = diatonicNumber(p) + iv.diatonic;
  const octave = Math.floor(dn / 7);
  const step = STEPS[((dn % 7) + 7) % 7]!;
  const natural = toMidi({ step, alter: 0, octave });
  const alter = toMidi(p) + iv.chromatic - natural;
  if (alter < -2 || alter > 2) {
    throw new RangeError(`Transposition produces unsupported alter ${alter}`);
  }
  return { step, alter, octave };
}

/** 음정이 5도권에서 몇 칸 이동하는지 (조표 이조에 사용). 장2도 = +2, 완전4도 = -1. */
export function intervalFifths(iv: Interval): number {
  return 7 * iv.chromatic - 12 * iv.diatonic;
}

const SHARP_ORDER: Step[] = ["F", "C", "G", "D", "A", "E", "B"];
const FLAT_ORDER: Step[] = ["B", "E", "A", "D", "G", "C", "F"];

/** 조표(fifths: -7~+7)가 해당 음이름에 주는 변화량. */
export function keySignatureAlter(fifths: number, step: Step): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(step) ? 1 : 0;
  if (fifths < 0) return FLAT_ORDER.slice(0, -fifths).includes(step) ? -1 : 0;
  return 0;
}

export const pitch = (step: Step, alter: number, octave: number): Pitch => ({ step, alter, octave });

/** "C4", "F#5", "Bb3", "Ebb2" 형식 문자열을 Pitch로 변환한다 (테스트·입력 보조용). */
export function parsePitch(s: string): Pitch {
  const m = /^([A-G])(##|#|bb|b|x)?(-?\d+)$/.exec(s);
  if (!m) throw new SyntaxError(`Invalid pitch: ${s}`);
  const acc = m[2] ?? "";
  const alter = { "": 0, "#": 1, x: 2, "##": 2, b: -1, bb: -2 }[acc]!;
  return { step: m[1] as Step, alter, octave: Number(m[3]) };
}
