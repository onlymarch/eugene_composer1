import { INSTRUMENTS, type InstrumentSpec } from "@composer-ai/score-model";

/** 다른 언어·약식 이름 → 카탈로그 ID. */
const ALIAS: Record<string, string> = {
  klavier: "piano", pianoforte: "piano", "acoustic grand piano": "piano", "grand piano": "piano",
  violine: "violin", geige: "violin", bratsche: "viola", violoncello: "cello", kontrabass: "contrabass", "double bass": "contrabass",
  flöte: "flute", horn: "horn-f", "french horn": "horn-f", trumpet: "trumpet-bb", clarinet: "clarinet-bb",
};

/**
 * 악기 이름으로 카탈로그 악기를 찾는다 (MusicXML·MIDI 가져오기 공용).
 * 순서: 정확히 같은 이름 → 별칭 → 이름 안에 카탈로그 이름이 낱말로 들어 있음("Piano (right)", "Violin I"; 긴 이름 우선).
 */
export function findInstrumentByName(name: string | undefined): InstrumentSpec | undefined {
  if (!name) return undefined;
  const specs = Object.values(INSTRUMENTS);
  const n = name.toLowerCase().trim();
  const exact = specs.find((s) => s.name.toLowerCase() === n) ?? (ALIAS[n] ? INSTRUMENTS[ALIAS[n]!] : undefined);
  if (exact) return exact;
  const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-zà-ÿ♭#]+/g, " ")} `;
  return [...specs].sort((a, b) => b.name.length - a.name.length).find((s) => words(n).includes(words(s.name)));
}
