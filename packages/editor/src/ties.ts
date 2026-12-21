import { produce } from "immer";
import {
  add,
  applyCommand,
  buildTimeline,
  type Command,
  type EventMark,
  isZero,
  markPositions,
  type Position,
  type StaffMark,
  cmp,
  type Duration,
  durationLength,
  type Fraction,
  frac,
  gt,
  type Id,
  type IdGenerator,
  lt,
  NOTE_VALUES,
  type Note,
  type Pitch,
  type Project,
  sub,
  type Timeline,
  toMidi,
  type VoiceEvent,
  ZERO,
} from "@composer-ai/score-model";

/**
 * 붙임줄과 마디선 넘김.
 *  - 마디선을 넘는 음표는 마디마다 기보 가능한 길이로 나누고 붙임줄로 잇는다.
 *  - 박자를 바꾸면 그 박자가 적용되는 구간의 음표를 새 마디선에 맞춰 다시 배치한다(재마디화).
 *  - 붙임줄은 "다음 이벤트에 같은 음(MIDI 번호)이 있을 때"만 유효하다. 아니면 정리 단계에서 지운다.
 */

// ───────────── 길이 나누기 ─────────────

/** 기보 가능한 길이 후보: 음표 종류 × 점 0~2개, 긴 것부터. */
const NOTATABLE: { d: Duration; len: Fraction }[] = NOTE_VALUES.flatMap((value) =>
  [0, 1, 2].map((dots) => {
    const d: Duration = { value, dots };
    return { d, len: durationLength(d) };
  }),
).sort((a, b) => cmp(b.len, a.len));

/** 길이를 기보 가능한 음표 길이들의 합으로 나눈다. 2의 거듭제곱으로 나타낼 수 없으면 null. */
export function notateLength(len: Fraction): Duration[] | null {
  const out: Duration[] = [];
  let left = len;
  while (gt(left, ZERO)) {
    const pick = NOTATABLE.find((c) => !gt(c.len, left));
    if (!pick) return null;
    out.push(pick.d);
    left = sub(left, pick.len);
  }
  return out;
}

export interface Piece {
  /** 마디 번호 (0부터). 기존 마디 수 이상이면 새로 만들 마디다. */
  measureIndex: number;
  offset: Fraction;
  duration: Duration;
}

/**
 * 음표 하나를 마디선에서 나눈다. 마디 안에 들어가면 원래 길이 그대로 한 조각이다.
 * lengthOf(i)는 i번째 마디의 길이이며, 아직 없는 마디에도 값을 줘야 한다.
 * 잇단음표는 마디선을 넘겨 나눌 수 없으므로 null을 돌려준다.
 */
export function splitAcrossBarlines(
  measureIndex: number,
  offset: Fraction,
  duration: Duration,
  lengthOf: (i: number) => Fraction,
): Piece[] | null {
  const total = durationLength(duration);
  if (!gt(add(offset, total), lengthOf(measureIndex))) return [{ measureIndex, offset, duration }];
  if (duration.tuplet) return null;
  const pieces: Piece[] = [];
  let left = total;
  let mi = measureIndex;
  let at = offset;
  while (gt(left, ZERO)) {
    const room = sub(lengthOf(mi), at);
    const take = lt(left, room) ? left : room;
    const parts = notateLength(take);
    if (!parts) return null;
    for (const d of parts) {
      pieces.push({ measureIndex: mi, offset: at, duration: d });
      at = add(at, durationLength(d));
    }
    left = sub(left, take);
    if (cmp(at, lengthOf(mi)) === 0) {
      mi++;
      at = ZERO;
    }
  }
  return pieces;
}

/** 새로 만드는 마디는 마지막 마디의 박자를 따른다. */
export function measureLengthFn(p: Project, tl: Timeline): (i: number) => Fraction {
  const last = p.measures.length - 1;
  const ts = tl.timeSignatureAt(last);
  const fresh = frac(ts.numerator, ts.denominator);
  return (i) => (i < p.measures.length ? tl.measureLengths[i]! : fresh);
}

/**
 * 조각들을 이벤트로 만든다. 화음이면 마지막 조각을 뺀 모든 조각의 음에 붙임줄을 단다.
 * 첫 조각은 firstId·원래 음 ID를 쓰고, 나머지 조각은 새 ID를 받는다.
 */
export function eventsFromPieces(
  pieces: Piece[],
  measureIds: Id[],
  content: { kind: "rest" } | { kind: "chord"; notes: Omit<Note, "id">[]; noteIds?: Id[]; marks?: EventMark[] },
  firstId: Id,
  ids: IdGenerator,
  tupletGroupId?: Id,
): VoiceEvent[] {
  return pieces.map((pc, k) => {
    const id = k === 0 ? firstId : ids();
    const position = { measureId: measureIds[pc.measureIndex]!, offset: pc.offset };
    const extra = tupletGroupId ? { tupletGroupId } : {};
    if (content.kind === "rest") return { id, kind: "rest", position, duration: pc.duration, ...extra };
    const last = k === pieces.length - 1;
    const notes: Note[] = content.notes.map((n, j) => {
      const { tieToNext, ...rest } = n;
      const tie = last ? !!tieToNext : true;
      return { ...rest, id: k === 0 && content.noteIds ? content.noteIds[j]! : ids(), ...(tie ? { tieToNext: true } : {}) };
    });
    // 음표 기호는 첫 조각에만 둔다 (붙임줄로 이어진 뒤 조각에는 아티큘레이션을 다시 쓰지 않는다).
    const marks = k === 0 && content.marks?.length ? { marks: content.marks } : {};
    return { id, kind: "chord", position, duration: pc.duration, notes, ...extra, ...marks };
  });
}

/** 필요한 만큼 마디를 끝에 덧붙이는 명령과, 덧붙인 뒤의 마디 ID 목록. */
export function ensureMeasures(p: Project, upToIndex: number, ids: IdGenerator): { commands: Command[]; measureIds: Id[] } {
  const measureIds = p.measures.map((m) => m.id);
  const added: { id: Id }[] = [];
  while (measureIds.length <= upToIndex) {
    const id = ids();
    added.push({ id });
    measureIds.push(id);
  }
  return {
    commands: added.length ? [{ type: "insertMeasures", index: p.measures.length, measures: added }] : [],
    measureIds,
  };
}

// ───────────── 붙임줄 정리 ─────────────

/** 다음 이벤트에 같은 음이 없는 붙임줄을 지우는 명령. 편집 후 정리 단계(withRestFill)에서 부른다. */
export function tieCleanup(p: Project): Command[] {
  const tl = buildTimeline(p);
  const out: Command[] = [];
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices) {
        const starts = new Map<string, VoiceEvent>();
        const key = (f: Fraction) => `${f.n}/${f.d}`;
        for (const e of voice.events) if (tl.measureIndex.has(e.position.measureId)) starts.set(key(tl.absolute(e.position)), e);
        for (const e of voice.events) {
          if (e.kind !== "chord" || !tl.measureIndex.has(e.position.measureId)) continue;
          const next = starts.get(key(add(tl.absolute(e.position), durationLength(e.duration))));
          for (const n of e.notes) {
            if (!n.tieToNext) continue;
            const ok = next?.kind === "chord" && next.notes.some((m) => toMidi(m.pitch) === toMidi(n.pitch));
            if (!ok) out.push({ type: "updateNote", noteId: n.id, patch: { tieToNext: false } });
          }
        }
      }
  return out;
}

// ───────────── 재마디화 ─────────────

/**
 * 박자 변경 명령(setTimeSignature)을 적용했을 때, 그 박자가 적용되는 구간(다음 박자표 전까지)의
 * 음표를 새 마디선에 맞춰 다시 배치하는 명령을 만든다.
 *  - 음표는 곡 안의 절대 위치를 유지한다. 마디선에 걸리면 나누고 붙임줄로 잇는다.
 *  - 쉼표는 지우고 정리 단계에서 다시 채운다(잇단음표 묶음에 속한 쉼표는 유지).
 *  - 내용이 구간을 넘치면 구간 끝(다음 박자표 앞)에 마디를 더한다.
 *  - 마디 길이가 그대로면 아무것도 하지 않는다.
 */
export function rebarCommands(
  p: Project,
  setCommand: Extract<Command, { type: "setTimeSignature" }>,
  ids: IdGenerator,
): { ok: true; commands: Command[] } | { ok: false; message: string } {
  const oldTl = buildTimeline(p);
  const start = oldTl.measureIndex.get(setCommand.measureId);
  if (start === undefined) return { ok: false, message: "마디를 찾을 수 없습니다." };
  const tsMeasures = new Set(p.timeline.timeSignatures.map((t) => oldTl.measureIndex.get(t.measureId)));
  let end = start + 1;
  while (end < p.measures.length && !tsMeasures.has(end)) end++;

  const tentative = produce(p, (d) => applyCommand(d, setCommand));
  const newTl = buildTimeline(tentative);
  let same = true;
  for (let i = start; i < end; i++) if (cmp(oldTl.measureLengths[i]!, newTl.measureLengths[i]!) !== 0) same = false;
  if (same) return { ok: true, commands: [] };

  const fresh = frac(setCommand.numerator, setCommand.denominator);
  const regionLen = end - start;
  const lengthOf = (j: number) => (j < regionLen ? newTl.measureLengths[start + j]! : fresh);
  const regionStart = oldTl.measureStarts[start]!;
  // 구간 안 상대 위치 → (구간 안 마디 번호, 오프셋)
  const locate = (rel: Fraction): { j: number; offset: Fraction } => {
    let j = 0;
    let at = rel;
    while (!lt(at, lengthOf(j))) {
      at = sub(at, lengthOf(j));
      j++;
    }
    return { j, offset: at };
  };

  const removes: Command[] = [];
  const placed: { voiceId: Id; pieces: Piece[]; event: VoiceEvent }[] = [];
  let maxJ = regionLen - 1;
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices)
        for (const e of voice.events) {
          const mi = oldTl.measureIndex.get(e.position.measureId);
          if (mi === undefined || mi < start || mi >= end) continue;
          removes.push({ type: "deleteEvent", eventId: e.id, remove: true });
          if (e.kind === "rest" && !e.tupletGroupId) continue;
          const { j, offset } = locate(sub(oldTl.absolute(e.position), regionStart));
          const pieces = splitAcrossBarlines(j, offset, e.duration, lengthOf);
          if (!pieces) return { ok: false, message: "잇단음표가 새 마디선에 걸려 박자를 바꿀 수 없습니다." };
          maxJ = Math.max(maxJ, pieces[pieces.length - 1]!.measureIndex);
          placed.push({ voiceId: voice.id, pieces, event: e });
        }

  // 오선 기호·음자리표·템포도 절대 위치를 유지하며 새 마디로 옮긴다.
  // asEnd: 범위 기호의 끝(끝나는 시점)이 마디선에 닿으면 다음 마디 0이 아니라 앞 마디 끝으로 둔다.
  type Rel = { j: number; offset: Fraction };
  const inRegion = (pos: Position) => {
    const mi = oldTl.measureIndex.get(pos.measureId);
    return mi !== undefined && mi >= start && mi < end;
  };
  const relocate = (pos: Position, asEnd = false): Rel => {
    const r = locate(sub(oldTl.absolute(pos), regionStart));
    if (asEnd && r.j > 0 && isZero(r.offset)) return { j: r.j - 1, offset: lengthOf(r.j - 1) };
    return r;
  };
  const pending: { make: (ids: Id[]) => Command | Command[] | null; rel: Rel[] }[] = [];
  for (const part of p.parts)
    for (const staff of part.staves) {
      for (const mk of staff.marks ?? []) {
        const ps = markPositions(mk);
        if (!ps.some(inRegion)) continue;
        const rel = ps.map((pos, k) => (inRegion(pos) ? relocate(pos, ps.length === 2 && k === 1 && mk.kind !== "slur") : null));
        const used = rel.filter((r): r is Rel => !!r);
        pending.push({
          rel: used,
          make: (rids) => {
            const at = (k: number) => (rel[k] ? { measureId: rids[rel[k]!.j]!, offset: rel[k]!.offset } : ps[k]!);
            const moved = "position" in mk ? { ...mk, position: at(0) } : { ...mk, start: at(0), end: at(1) };
            return { type: "replaceStaffMark", mark: moved as StaffMark };
          },
        });
      }
      for (const c of staff.clefs) {
        if (!inRegion(c.position)) continue;
        const r = relocate(c.position);
        pending.push({
          rel: [r],
          make: (rids) => {
            const to = { measureId: rids[r.j]!, offset: r.offset };
            if (to.measureId === c.position.measureId && cmp(to.offset, c.position.offset) === 0) return null;
            return [
              { type: "removeClef", eventId: c.id },
              { type: "setClef", id: c.id, staffId: staff.id, position: to, clef: c.clef },
            ];
          },
        });
      }
    }
  for (const t of p.timeline.tempos) {
    if (!inRegion(t.position)) continue;
    const r = relocate(t.position);
    pending.push({
      rel: [r],
      make: (rids) => {
        const to = { measureId: rids[r.j]!, offset: r.offset };
        if (to.measureId === t.position.measureId && cmp(to.offset, t.position.offset) === 0) return null;
        return [
          { type: "removeTempo", eventId: t.id },
          { type: "setTempo", id: t.id, position: to, bpm: t.bpm, beatUnit: t.beatUnit, ...(t.text !== undefined ? { text: t.text } : {}) },
        ];
      },
    });
  }
  for (const pd of pending) for (const r of pd.rel) maxJ = Math.max(maxJ, r.j);

  const regionIds = p.measures.slice(start, end).map((m) => m.id);
  const added: { id: Id }[] = [];
  while (regionIds.length <= maxJ) {
    const id = ids();
    added.push({ id });
    regionIds.push(id);
  }
  const remap: Command[] = pending.flatMap((pd) => {
    const c = pd.make(regionIds);
    return c === null ? [] : Array.isArray(c) ? c : [c];
  });
  const commands: Command[] = [setCommand, ...removes];
  if (added.length) commands.push({ type: "insertMeasures", index: end, measures: added });
  for (const { voiceId, pieces, event } of placed) {
    const content =
      event.kind === "rest"
        ? ({ kind: "rest" } as const)
        : {
            kind: "chord" as const,
            notes: event.notes.map(({ id: _id, ...n }) => n),
            noteIds: event.notes.map((n) => n.id),
            marks: event.marks,
          };
    for (const ev of eventsFromPieces(pieces, regionIds, content, event.id, ids, event.tupletGroupId))
      commands.push({ type: "insertEvent", voiceId, event: ev });
  }
  commands.push(...remap);
  return { ok: true, commands };
}

/** 같은 음높이(MIDI)인지. 붙임줄 연결 판정에 쓴다. */
export const samePitch = (a: Pitch, b: Pitch) => toMidi(a) === toMidi(b);
