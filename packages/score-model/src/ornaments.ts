import { add, cmp, frac, type Fraction, mul, sub } from "./fraction.js";
import type { EventMark } from "./marks.js";
import { type Pitch, type Step, toMidi } from "./pitch.js";

/**
 * 장식음을 실제 음들로 푼다 (M5 재생). 이 앱의 관례 선택이며 시대·작곡가마다 다르다.
 *  - 트릴: 으뜸음에서 시작해 윗음과 번갈아 1초에 약 12개. 으뜸음으로 끝난다.
 *  - 모르덴트: 으뜸음–아랫음–으뜸음. 프랄트릴러: 으뜸음–윗음–으뜸음. 앞의 두 음은 약 0.07초.
 *  - 턴: 윗음–으뜸음–아랫음–으뜸음. 앞의 세 음은 약 0.1초.
 *  - 윗음·아랫음은 조표를 따른 온음계 이웃음이다. 마디 안의 임시표는 따르지 않는다.
 */
export const ORNAMENTS = ["trill", "mordent", "inverted-mordent", "turn"] as const;
export type Ornament = (typeof ORNAMENTS)[number];

export const ornamentOf = (marks: readonly EventMark[]): Ornament | undefined => ORNAMENTS.find((o) => marks.includes(o));

const STEPS: readonly Step[] = ["C", "D", "E", "F", "G", "A", "B"];
const SHARPS: readonly Step[] = ["F", "C", "G", "D", "A", "E", "B"];

/** 조표(fifths) 안에서 한 음계 위(1)·아래(-1) 음의 MIDI 번호. pitch는 실음이다. */
export function neighbor(pitch: Pitch, direction: 1 | -1, fifths: number): number {
  const i = STEPS.indexOf(pitch.step) + direction;
  const step = STEPS[(i + 7) % 7]!;
  const octave = pitch.octave + Math.floor(i / 7);
  const alter = fifths > 0 ? (SHARPS.indexOf(step) < fifths ? 1 : 0) : SHARPS.indexOf(step) >= 7 + fifths ? -1 : 0;
  return toMidi({ step, octave, alter });
}

export interface Piece {
  midi: number;
  start: Fraction;
  end: Fraction;
}

/** [start, end) 동안 울리는 장식음. seconds는 그 길이를 초로 바꾼 값이다. */
export function ornamentPieces(ornament: Ornament, main: number, upper: number, lower: number, start: Fraction, end: Fraction, seconds: number): Piece[] {
  const length = sub(end, start);
  const at = (i: number, unit: Fraction) => add(start, mul(unit, frac(i)));
  if (ornament === "trill") {
    let count = Math.max(3, Math.round(seconds * 12));
    if (count % 2 === 0) count++;
    const unit = mul(length, frac(1, count));
    return Array.from({ length: count }, (_, i) => ({ midi: i % 2 ? upper : main, start: at(i, unit), end: at(i + 1, unit) }));
  }
  const short = ornament === "turn" ? [upper, main, lower] : [main, ornament === "mordent" ? lower : upper];
  // 짧은 음 하나의 길이: 정해진 초 이하, 전체의 1/4 이하
  const quick = ornament === "turn" ? 0.1 : 0.07;
  const unit = mul(length, frac(1, Math.max(4, Math.round(seconds / quick))));
  const pieces = short.map((midi, i) => ({ midi, start: at(i, unit), end: at(i + 1, unit) }));
  return [...pieces, { midi: main, start: at(short.length, unit), end }];
}

/** 펼친 악보에서 페달을 밟고 있는 구간. */
export interface Span {
  start: Fraction;
  end: Fraction;
}

/** 페달 구간 안에서 끝나는 음은 발을 뗄 때까지 울린다. 같은 음을 다시 치면 거기서 끊는다. */
export function sustain<T extends { midi: number; start: Fraction; end: Fraction }>(notes: readonly T[], spans: readonly Span[]): void {
  if (!spans.length) return;
  const onsets = new Map<number, Fraction[]>();
  for (const n of notes) onsets.set(n.midi, [...(onsets.get(n.midi) ?? []), n.start]);
  for (const n of notes) {
    const span = spans.find((s) => cmp(n.end, s.start) > 0 && cmp(n.end, s.end) < 0);
    if (!span) continue;
    let end = span.end;
    for (const next of onsets.get(n.midi)!) if (cmp(next, n.end) >= 0 && cmp(next, end) < 0) end = next;
    n.end = end;
  }
}
