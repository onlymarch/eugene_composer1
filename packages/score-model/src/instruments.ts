import { CLEFS, type Clef } from "./clef.js";
import type { Pitch } from "./pitch.js";
import type { Instrument } from "./types.js";

/**
 * 악기 카탈로그 (M3-c 확장). 나열 순서는 총보 관례 순서(목관·금관·타악기·발현·건반·성악·현)다. 음역은 일반적인 관현악법 교재 기준의 실음 범위이며,
 * 연주자·악기 사양에 따라 다를 수 있으므로 위반 시 Error가 아닌 Warning으로 처리한다.
 */
export interface InstrumentSpec extends Instrument {
  abbreviation: string;
  /** 오선별 기본 음자리표. 길이 = 오선 수. */
  defaultClefs: Clef[];
}

const NONE = { diatonic: 0, chromatic: 0 };
/** 한 옥타브 아래로 소리 나는 악기 (콘트라베이스·기타). */
const OCT_DOWN = { diatonic: -7, chromatic: -12 };

type Spec = Omit<InstrumentSpec, "id">;
const list: [string, Spec][] = [
  ["piccolo", { name: "Piccolo", abbreviation: "Picc.", family: "woodwind", transposition: { diatonic: 7, chromatic: 12 }, range: { lowest: 74, highest: 108 }, midiProgram: 72, defaultClefs: [CLEFS.treble] }],
  ["flute", { name: "Flute", abbreviation: "Fl.", family: "woodwind", transposition: NONE, range: { lowest: 60, highest: 96 }, midiProgram: 73, defaultClefs: [CLEFS.treble] }],
  ["oboe", { name: "Oboe", abbreviation: "Ob.", family: "woodwind", transposition: NONE, range: { lowest: 58, highest: 91 }, midiProgram: 68, defaultClefs: [CLEFS.treble] }],
  ["clarinet-bb", { name: "Clarinet in B♭", abbreviation: "Cl.", family: "woodwind", transposition: { diatonic: -1, chromatic: -2 }, range: { lowest: 50, highest: 94 }, midiProgram: 71, defaultClefs: [CLEFS.treble] }],
  ["bassoon", { name: "Bassoon", abbreviation: "Bsn.", family: "woodwind", transposition: NONE, range: { lowest: 34, highest: 75 }, midiProgram: 70, defaultClefs: [CLEFS.bass] }],
  ["alto-sax-eb", { name: "Alto Saxophone in E♭", abbreviation: "A. Sax.", family: "woodwind", transposition: { diatonic: -5, chromatic: -9 }, range: { lowest: 49, highest: 80 }, midiProgram: 65, defaultClefs: [CLEFS.treble] }],
  ["horn-f", { name: "Horn in F", abbreviation: "Hn.", family: "brass", transposition: { diatonic: -4, chromatic: -7 }, range: { lowest: 34, highest: 77 }, midiProgram: 60, defaultClefs: [CLEFS.treble] }],
  ["trumpet-bb", { name: "Trumpet in B♭", abbreviation: "Tpt.", family: "brass", transposition: { diatonic: -1, chromatic: -2 }, range: { lowest: 52, highest: 82 }, midiProgram: 56, defaultClefs: [CLEFS.treble] }],
  ["trombone", { name: "Trombone", abbreviation: "Tbn.", family: "brass", transposition: NONE, range: { lowest: 40, highest: 72 }, midiProgram: 57, defaultClefs: [CLEFS.bass] }],
  ["tuba", { name: "Tuba", abbreviation: "Tba.", family: "brass", transposition: NONE, range: { lowest: 28, highest: 65 }, midiProgram: 58, defaultClefs: [CLEFS.bass] }],
  ["timpani", { name: "Timpani", abbreviation: "Timp.", family: "percussion", transposition: NONE, range: { lowest: 38, highest: 57 }, midiProgram: 47, defaultClefs: [CLEFS.bass] }],
  ["snare-drum", { name: "Snare Drum", abbreviation: "S.D.", family: "percussion", transposition: NONE, midiProgram: 0, unpitched: { midiKey: 38, display: { step: "E", octave: 4 } }, defaultClefs: [CLEFS.percussion] }],
  ["bass-drum", { name: "Bass Drum", abbreviation: "B.D.", family: "percussion", transposition: NONE, midiProgram: 0, unpitched: { midiKey: 36, display: { step: "E", octave: 4 } }, defaultClefs: [CLEFS.percussion] }],
  ["suspended-cymbal", { name: "Suspended Cymbal", abbreviation: "Sus. Cym.", family: "percussion", transposition: NONE, midiProgram: 0, unpitched: { midiKey: 49, display: { step: "E", octave: 4 } }, defaultClefs: [CLEFS.percussion] }],
  ["triangle", { name: "Triangle", abbreviation: "Tri.", family: "percussion", transposition: NONE, midiProgram: 0, unpitched: { midiKey: 81, display: { step: "E", octave: 4 } }, defaultClefs: [CLEFS.percussion] }],
  ["woodblock", { name: "Woodblock", abbreviation: "W.B.", family: "percussion", transposition: NONE, midiProgram: 0, unpitched: { midiKey: 76, display: { step: "E", octave: 4 } }, defaultClefs: [CLEFS.percussion] }],
  ["harp", { name: "Harp", abbreviation: "Hp.", family: "plucked", transposition: NONE, range: { lowest: 23, highest: 104 }, midiProgram: 46, defaultClefs: [CLEFS.treble, CLEFS.bass] }],
  ["guitar", { name: "Guitar", abbreviation: "Gtr.", family: "plucked", transposition: OCT_DOWN, range: { lowest: 40, highest: 83 }, midiProgram: 24, defaultClefs: [CLEFS.treble] }],
  ["piano", { name: "Piano", abbreviation: "Pno.", family: "keyboard", transposition: NONE, range: { lowest: 21, highest: 108 }, midiProgram: 0, defaultClefs: [CLEFS.treble, CLEFS.bass] }],
  ["soprano", { name: "Soprano", abbreviation: "S.", family: "voice", transposition: NONE, range: { lowest: 60, highest: 81 }, midiProgram: 52, defaultClefs: [CLEFS.treble] }],
  ["alto", { name: "Alto", abbreviation: "A.", family: "voice", transposition: NONE, range: { lowest: 53, highest: 74 }, midiProgram: 52, defaultClefs: [CLEFS.treble] }],
  ["tenor", { name: "Tenor", abbreviation: "T.", family: "voice", transposition: NONE, range: { lowest: 48, highest: 69 }, midiProgram: 52, defaultClefs: [CLEFS.treble8vb] }],
  ["bass-voice", { name: "Bass", abbreviation: "B.", family: "voice", transposition: NONE, range: { lowest: 40, highest: 64 }, midiProgram: 52, defaultClefs: [CLEFS.bass] }],
  ["violin", { name: "Violin", abbreviation: "Vln.", family: "strings", transposition: NONE, range: { lowest: 55, highest: 103 }, midiProgram: 40, defaultClefs: [CLEFS.treble] }],
  ["viola", { name: "Viola", abbreviation: "Vla.", family: "strings", transposition: NONE, range: { lowest: 48, highest: 91 }, midiProgram: 41, defaultClefs: [CLEFS.alto] }],
  ["cello", { name: "Violoncello", abbreviation: "Vc.", family: "strings", transposition: NONE, range: { lowest: 36, highest: 84 }, midiProgram: 42, defaultClefs: [CLEFS.bass] }],
  ["contrabass", { name: "Contrabass", abbreviation: "Cb.", family: "strings", transposition: OCT_DOWN, range: { lowest: 28, highest: 67 }, midiProgram: 43, defaultClefs: [CLEFS.bass] }],
];

export const INSTRUMENTS: Record<string, InstrumentSpec> = Object.fromEntries(list.map(([id, spec]) => [id, { id, ...spec }]));

/** 총보 관례 순서에서 악기의 자리 (카탈로그에 없으면 끝). 파트 자동 배치에 쓴다. */
export function scoreOrderIndex(instrumentId: string): number {
  const i = list.findIndex(([id]) => id === instrumentId);
  return i < 0 ? list.length : i;
}

/** 한 그룹으로 SATB 합창(소프라노·알토·테너·베이스)을 만든다. */
export const CHOIR_SATB = ["soprano", "alto", "tenor", "bass-voice"] as const;

/** 옥타브만 다른 이조(피콜로·기타·콘트라베이스): 실음 보기에서도 기보 옥타브를 유지한다. */
export const isOctaveTransposition = (iv: { diatonic: number; chromatic: number }) => iv.chromatic % 12 === 0 && iv.diatonic % 7 === 0;

/** 음높이 없는 타악기 파트에 넣을 표시 음높이 (그 밖의 악기는 입력 음 그대로). */
export function normalizeForInstrument<P extends { step: Pitch["step"]; octave: number; alter: number }>(instrument: Instrument, pitch: P): P {
  const u = instrument.unpitched;
  return u ? { ...pitch, step: u.display.step, octave: u.display.octave, alter: 0 } : pitch;
}
