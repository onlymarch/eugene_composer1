import {
  add,
  buildTimeline,
  cmp,
  type Command,
  type DynamicValue,
  durationLength,
  type EventMark,
  type Fraction,
  type Id,
  type IdGenerator,
  type Position,
  type Project,
  type StaffMark,
  type Staff,
  type VoiceEvent,
} from "@composer-ai/score-model";
import { type EditResult, locateEvent } from "./ops.js";

/**
 * 표현 기호 편집 (M3-b).
 * 음표 기호는 선택한 화음에, 오선 기호는 선택 범위(첫 이벤트 시작 ~ 마지막 이벤트 끝)에 붙인다.
 */

const fail = (message: string): EditResult => ({ ok: false, message });

/** 함께 붙일 수 없는 음표 기호 묶음. 하나를 켜면 같은 묶음의 다른 기호는 꺼진다. */
const EXCLUSIVE: EventMark[][] = [
  ["staccato", "staccatissimo"],
  ["accent", "marcato"],
  ["trill", "mordent", "inverted-mordent", "turn"],
];

/** 선택한 화음 모두에 기호가 있으면 끄고, 아니면 모두에 켠다. 쉼표는 건너뛴다. */
export function toggleEventMark(p: Project, eventIds: Id[], mark: EventMark): EditResult {
  const chords = eventIds
    .map((id) => locateEvent(p, id)?.event)
    .filter((e): e is VoiceEvent & { kind: "chord" } => e?.kind === "chord");
  if (!chords.length) return fail("음표를 먼저 선택하세요. 쉼표에는 음표 기호를 붙일 수 없습니다.");
  const allHave = chords.every((e) => e.marks?.includes(mark));
  const group = EXCLUSIVE.find((g) => g.includes(mark)) ?? [mark];
  const commands: Command[] = chords.map((e) => {
    const rest = (e.marks ?? []).filter((m) => (allHave ? m !== mark : !group.includes(m)));
    return { type: "setEventMarks", eventId: e.id, marks: allHave ? rest : [...rest, mark] };
  });
  return { ok: true, commands, selectEventId: chords.at(-1)!.id };
}

interface Span {
  staff: Staff;
  start: Position;
  /** 마지막 이벤트가 끝나는 시점 (마디 안 위치, 마디 길이와 같을 수 있다). */
  end: Position;
  /** 마지막 화음의 시작 위치 (이음줄 끝). */
  lastChordStart: Position | null;
  firstChordStart: Position | null;
  voiceNumber: number;
  chordCount: number;
}

/** 선택의 시간 범위. 선택은 한 오선 안이어야 한다. */
function selectionSpan(p: Project, eventIds: Id[]): Span | string {
  const locs = eventIds.map((id) => locateEvent(p, id)).filter((x) => !!x);
  if (!locs.length) return "기호를 붙일 음표를 먼저 선택하세요.";
  const staff = locs[0]!.staff;
  if (locs.some((l) => l.staff.id !== staff.id)) return "한 오선 안에서만 범위를 고를 수 있습니다.";
  const tl = buildTimeline(p);
  const abs = (e: VoiceEvent) => tl.absolute(e.position);
  const sorted = [...locs].sort((a, b) => cmp(abs(a.event), abs(b.event)));
  const first = sorted[0]!.event;
  const last = sorted.reduce((best, l) => {
    const endOf = (e: VoiceEvent) => add(abs(e), durationLength(e.duration));
    return cmp(endOf(l.event), endOf(best.event)) > 0 ? l : best;
  }).event;
  const lastEnd: Fraction = add(last.position.offset, durationLength(last.duration));
  const chords = sorted.filter((l) => l.event.kind === "chord");
  const voices = new Set(chords.map((l) => l.voice.number));
  return {
    staff,
    start: first.position,
    end: { measureId: last.position.measureId, offset: lastEnd },
    firstChordStart: chords[0]?.event.position ?? null,
    lastChordStart: chords.at(-1)?.event.position ?? null,
    voiceNumber: voices.size === 1 ? [...voices][0]! : -1,
    chordCount: new Set(chords.map((l) => `${l.event.position.measureId}:${l.event.position.offset.n}/${l.event.position.offset.d}`)).size,
  };
}

export type RangeMarkSpec =
  | { kind: "hairpin"; type: "crescendo" | "diminuendo" }
  | { kind: "pedal" }
  | { kind: "octave"; shift: 8 | -8 | 15 | -15 }
  | { kind: "slur" };

/** 선택 범위에 헤어핀·페달·옥타브 선·이음줄을 붙인다. */
export function addRangeMark(p: Project, eventIds: Id[], spec: RangeMarkSpec, ids: IdGenerator): EditResult {
  const span = selectionSpan(p, eventIds);
  if (typeof span === "string") return fail(span);
  let mark: StaffMark;
  if (spec.kind === "slur") {
    if (span.voiceNumber < 0) return fail("이음줄은 한 성부의 음표에만 붙일 수 있습니다.");
    if (span.chordCount < 2) return fail("이음줄은 음표를 두 개 이상 선택해야 합니다.");
    mark = { id: ids(), kind: "slur", voice: span.voiceNumber, start: span.firstChordStart!, end: span.lastChordStart! };
  } else if (spec.kind === "hairpin") mark = { id: ids(), kind: "hairpin", type: spec.type, start: span.start, end: span.end };
  else if (spec.kind === "pedal") mark = { id: ids(), kind: "pedal", start: span.start, end: span.end };
  else mark = { id: ids(), kind: "octave", shift: spec.shift, start: span.start, end: span.end };
  return { ok: true, commands: [{ type: "addStaffMark", staffId: span.staff.id, mark }], selectEventId: eventIds.at(-1) };
}

const samePos = (a: Position, b: Position) => a.measureId === b.measureId && cmp(a.offset, b.offset) === 0;

/** 선택의 첫 위치에 셈여림을 넣는다. 같은 위치의 셈여림은 바꾼다. */
export function setDynamic(p: Project, eventIds: Id[], value: DynamicValue, ids: IdGenerator): EditResult {
  const span = selectionSpan(p, eventIds);
  if (typeof span === "string") return fail(span);
  const old = span.staff.marks?.find((m) => m.kind === "dynamic" && samePos(m.position, span.start));
  const mark: StaffMark = { id: old?.id ?? ids(), kind: "dynamic", position: span.start, value };
  return {
    ok: true,
    commands: [old ? { type: "replaceStaffMark", mark } : { type: "addStaffMark", staffId: span.staff.id, mark }],
    selectEventId: eventIds.at(-1),
  };
}

/** 선택의 첫 위치에 글자(표현 지시어)를 넣는다. */
export function addText(p: Project, eventIds: Id[], text: string, placement: "above" | "below", ids: IdGenerator): EditResult {
  if (!text.trim()) return fail("글자를 입력하세요.");
  const span = selectionSpan(p, eventIds);
  if (typeof span === "string") return fail(span);
  return {
    ok: true,
    commands: [{ type: "addStaffMark", staffId: span.staff.id, mark: { id: ids(), kind: "text", position: span.start, text: text.trim(), placement } }],
    selectEventId: eventIds.at(-1),
  };
}

/** 선택 범위 안에서 시작하는 오선 기호와 선택한 화음의 음표 기호를 모두 지운다. */
export function clearMarks(p: Project, eventIds: Id[]): EditResult {
  const span = selectionSpan(p, eventIds);
  if (typeof span === "string") return fail(span);
  const tl = buildTimeline(p);
  const a = tl.absolute(span.start);
  const b = tl.absolute(span.end);
  const commands: Command[] = [];
  for (const mk of span.staff.marks ?? []) {
    const t = tl.absolute("position" in mk ? mk.position : mk.start);
    if (cmp(t, a) >= 0 && cmp(t, b) < 0) commands.push({ type: "removeStaffMark", markId: mk.id });
  }
  for (const id of eventIds) {
    const e = locateEvent(p, id)?.event;
    if (e?.kind === "chord" && e.marks?.length) commands.push({ type: "setEventMarks", eventId: e.id, marks: [] });
  }
  if (!commands.length) return fail("선택 범위에 지울 기호가 없습니다.");
  return { ok: true, commands, selectEventId: eventIds.at(-1) };
}

/** 오선 기호 목록 (선택 범위와 겹치는 것). 패널 표시용. */
export function marksInSelection(p: Project, eventIds: Id[]): StaffMark[] {
  const span = selectionSpan(p, eventIds);
  if (typeof span === "string") return [];
  const tl = buildTimeline(p);
  const a = tl.absolute(span.start);
  const b = tl.absolute(span.end);
  return (span.staff.marks ?? []).filter((mk) => {
    const ps = "position" in mk ? [mk.position, mk.position] : [mk.start, mk.end];
    return cmp(tl.absolute(ps[0]!), b) < 0 && cmp(tl.absolute(ps[1]!), a) >= 0;
  });
}
