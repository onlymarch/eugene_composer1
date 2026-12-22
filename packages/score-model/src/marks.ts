import type { Id, Position } from "./types.js";

/**
 * 표현 기호 (M3-b).
 *
 * 세 종류로 나눠 저장한다.
 *  1) 음표 기호(EventMark): 아티큘레이션·페르마타·장식음. 화음 이벤트에 붙는다.
 *  2) 오선 기호(StaffMark): 셈여림·헤어핀·글자·이음줄·페달·옥타브 선. 오선에 붙고 "위치"로 대상을 가리킨다.
 *     음높이를 바꾸면 이벤트가 새 ID로 바뀌는 경우가 있어서, ID 대신 위치(마디 ID + 오프셋)를 쓴다.
 *     범위 기호의 end는 "끝나는 시점"(마지막 음의 끝)이다. 이음줄만 end가 마지막 음의 "시작" 위치다.
 *  3) 마디 구조(MeasureStructure): 세로줄 모양·도돌이표·1·2번 괄호·Segno·Coda·D.C. 등. 마디에 붙는다.
 *
 * 재생 반영(M5): 셈여림·헤어핀 → 세기(dynamics.ts), 스타카토·악센트·마르카토 → 길이·세기(performance.ts).
 * 페르마타는 늘이기, 도돌이표·D.C. 등은 재생 순서(play-order.ts)로 반영한다. 장식음·페달은 ornaments.ts로 푼다. 이음줄은 반영하지 않는다.
 */

export const EVENT_MARKS = [
  "staccato",
  "staccatissimo",
  "accent",
  "tenuto",
  "marcato",
  "fermata",
  "trill",
  "mordent",
  "inverted-mordent",
  "turn",
] as const;
export type EventMark = (typeof EVENT_MARKS)[number];

export const DYNAMICS = ["ppp", "pp", "p", "mp", "mf", "f", "ff", "fff", "sf", "sfz", "fp", "rfz"] as const;
export type DynamicValue = (typeof DYNAMICS)[number];

export type StaffMark =
  | { id: Id; kind: "dynamic"; position: Position; value: DynamicValue }
  | { id: Id; kind: "text"; position: Position; text: string; placement: "above" | "below" }
  | { id: Id; kind: "hairpin"; start: Position; end: Position; type: "crescendo" | "diminuendo" }
  | { id: Id; kind: "pedal"; start: Position; end: Position }
  /** shift: 8 = 8va(한 옥타브 위에서 연주), -8 = 8vb, 15 = 15ma, -15 = 15mb. 저장 음높이는 실제 소리 기준이다. */
  | { id: Id; kind: "octave"; start: Position; end: Position; shift: 8 | -8 | 15 | -15 }
  /** voice: 성부 번호. start = 첫 음 시작, end = 마지막 음 시작. */
  | { id: Id; kind: "slur"; voice: number; start: Position; end: Position };

export type StaffMarkKind = StaffMark["kind"];

export const BARLINES = ["regular", "double", "final", "dashed", "heavy"] as const;
export type BarlineStyle = (typeof BARLINES)[number];

export const JUMPS = ["fine", "dc", "dc-al-fine", "dc-al-coda", "ds", "ds-al-fine", "ds-al-coda", "to-coda"] as const;
export type Jump = (typeof JUMPS)[number];

export const JUMP_TEXT: Record<Jump, string> = {
  fine: "Fine",
  dc: "D.C.",
  "dc-al-fine": "D.C. al Fine",
  "dc-al-coda": "D.C. al Coda",
  ds: "D.S.",
  "ds-al-fine": "D.S. al Fine",
  "ds-al-coda": "D.S. al Coda",
  "to-coda": "To Coda",
};

/** 마디 구조 표시. 모두 선택 사항이다. */
export interface MeasureStructure {
  /** 마디 끝 세로줄 모양 (도돌이표가 있으면 도돌이표가 우선). */
  barline?: BarlineStyle;
  /** 이 마디 시작에 도돌이 시작 표. */
  repeatStart?: boolean;
  /** 이 마디 끝에 도돌이 끝 표. */
  repeatEnd?: boolean;
  /** 이 마디가 속한 번호 괄호(1·2번 괄호). 연속한 마디가 같은 값이면 한 괄호다. */
  ending?: number[];
  /** 마디 시작 표지. */
  segno?: boolean;
  coda?: boolean;
  /** 마디 끝 지시. */
  jump?: Jump;
  /** 레이아웃 (M3-c): 이 마디에서 새 줄을 시작한다. */
  systemBreak?: boolean;
}

/** 범위 기호의 시작·끝 위치 목록 (마디 삭제·재마디화에서 쓴다). */
export function markPositions(m: StaffMark): Position[] {
  return "position" in m ? [m.position] : [m.start, m.end];
}
