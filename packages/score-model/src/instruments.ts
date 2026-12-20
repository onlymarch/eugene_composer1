import { CLEFS, type Clef } from "./clef.js";
import type { Instrument } from "./types.js";

/**
 * 최소 악기 카탈로그. 음역은 일반적인 관현악법 교재 기준의 실음 범위이며,
 * 연주자·악기 사양에 따라 다를 수 있으므로 위반 시 Error가 아닌 Warning으로 처리한다.
 */
export interface InstrumentSpec extends Instrument {
  abbreviation: string;
  /** 오선별 기본 음자리표. 길이 = 오선 수. */
  defaultClefs: Clef[];
}

const NONE = { diatonic: 0, chromatic: 0 };

export const INSTRUMENTS: Record<string, InstrumentSpec> = {
  piano: {
    id: "piano",
    name: "Piano",
    abbreviation: "Pno.",
    transposition: NONE,
    range: { lowest: 21, highest: 108 },
    midiProgram: 0,
    defaultClefs: [CLEFS.treble, CLEFS.bass],
  },
  violin: {
    id: "violin",
    name: "Violin",
    abbreviation: "Vln.",
    transposition: NONE,
    range: { lowest: 55, highest: 103 },
    midiProgram: 40,
    defaultClefs: [CLEFS.treble],
  },
  viola: {
    id: "viola",
    name: "Viola",
    abbreviation: "Vla.",
    transposition: NONE,
    range: { lowest: 48, highest: 91 },
    midiProgram: 41,
    defaultClefs: [CLEFS.alto],
  },
  cello: {
    id: "cello",
    name: "Violoncello",
    abbreviation: "Vc.",
    transposition: NONE,
    range: { lowest: 36, highest: 84 },
    midiProgram: 42,
    defaultClefs: [CLEFS.bass],
  },
  flute: {
    id: "flute",
    name: "Flute",
    abbreviation: "Fl.",
    transposition: NONE,
    range: { lowest: 60, highest: 96 },
    midiProgram: 73,
    defaultClefs: [CLEFS.treble],
  },
  "clarinet-bb": {
    id: "clarinet-bb",
    name: "Clarinet in B♭",
    abbreviation: "Cl.",
    transposition: { diatonic: -1, chromatic: -2 },
    range: { lowest: 50, highest: 94 },
    midiProgram: 71,
    defaultClefs: [CLEFS.treble],
  },
  "horn-f": {
    id: "horn-f",
    name: "Horn in F",
    abbreviation: "Hn.",
    transposition: { diatonic: -4, chromatic: -7 },
    range: { lowest: 34, highest: 77 },
    midiProgram: 60,
    defaultClefs: [CLEFS.treble],
  },
};
