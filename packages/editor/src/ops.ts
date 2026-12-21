import { produce } from "immer";
import {
  add,
  applyCommand,
  baseLength,
  buildTimeline,
  clefAt,
  type Command,
  CommandError,
  cmp,
  type Duration,
  type EventMark,
  durationLength,
  type Fraction,
  frac,
  gt,
  type Id,
  type IdGenerator,
  keySignatureAlter,
  lt,
  type NoteValue,
  type Part,
  type Note,
  type Pitch,
  pitchAtStaffPosition,
  type Project,
  type Staff,
  STEPS,
  type Step,
  sub,
  toMidi,
  transposePitch,
  type Voice,
  type VoiceEvent,
  writtenKeyFifths,
  ZERO,
  diatonicNumber,
  normalizeForInstrument,
} from "@composer-ai/score-model";
import { ensureMeasures, eventsFromPieces, measureLengthFn, rebarCommands, splitAcrossBarlines, tieCleanup } from "./ties.js";

/**
 * 편집기 동작 → Score Model 명령(Command[]) 변환.
 * 화면(DOM)에 의존하지 않는 순수 함수라서 단위 테스트로 검증한다.
 * 실제 적용은 history.execute()가 하며, 여기서는 명령만 만든다.
 */

/** 입력 위치. 선택한 음표가 있으면 그 위치, 없으면 마디 시작. */
export interface Cursor {
  voiceId: Id;
  measureId: Id;
  offset: Fraction;
}

export type EditResult =
  | { ok: true; commands: Command[]; cursor?: Cursor; selectEventId?: Id }
  | { ok: false; message: string };

const fail = (message: string): EditResult => ({ ok: false, message });

// ───────────── 조회 ─────────────

export interface EventLocation {
  part: Part;
  staff: Staff;
  voice: Voice;
  event: VoiceEvent;
}

export function locateEvent(p: Project, eventId: Id): EventLocation | null {
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices) {
        const event = voice.events.find((e) => e.id === eventId);
        if (event) return { part, staff, voice, event };
      }
  return null;
}

export function locateNote(p: Project, noteId: Id): (EventLocation & { noteIndex: number }) | null {
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices)
        for (const event of voice.events)
          if (event.kind === "chord") {
            const noteIndex = event.notes.findIndex((n) => n.id === noteId);
            if (noteIndex >= 0) return { part, staff, voice, event, noteIndex };
          }
  return null;
}

export function locateVoice(p: Project, voiceId: Id): { part: Part; staff: Staff; voice: Voice } | null {
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices) if (voice.id === voiceId) return { part, staff, voice };
  return null;
}

/** 성부의 모든 이벤트를 곡 순서(마디 순서 → 마디 안 위치)로 정렬한다. */
export function orderedEvents(p: Project, voice: Voice): VoiceEvent[] {
  const idx = new Map(p.measures.map((m, i) => [m.id, i]));
  return [...voice.events].sort((a, b) => {
    const d = idx.get(a.position.measureId)! - idx.get(b.position.measureId)!;
    return d !== 0 ? d : cmp(a.position.offset, b.position.offset);
  });
}

// ───────────── 쉼표 자동 채움 ─────────────

const REST_VALUES: NoteValue[] = ["whole", "half", "quarter", "eighth", "16th", "32nd", "64th"];

/** 박 경계에 맞춰 빈 구간을 표준 쉼표로 나눈다. 2의 거듭제곱으로 나눌 수 없는 나머지는 남긴다. */
export function decomposeRests(start: Fraction, end: Fraction): { offset: Fraction; value: NoteValue }[] {
  const out: { offset: Fraction; value: NoteValue }[] = [];
  let at = start;
  while (lt(at, end)) {
    const pick = REST_VALUES.find((v) => {
      const len = baseLength(v);
      const q = frac(at.n * len.d, at.d * len.n); // at / len
      return q.d === 1 && !gt(add(at, len), end);
    });
    if (!pick) break;
    out.push({ offset: at, value: pick });
    at = add(at, baseLength(pick));
  }
  return out;
}

/**
 * 성부·마디마다 빈 시간을 쉼표로 채우고 깨진 부분을 정리하는 명령을 만든다.
 *  - 음표(또는 잇단음표 묶음)가 하나도 없는 성부·마디의 쉼표는 지운다 (온쉼표 마디로 표시됨).
 *  - 마디 길이를 넘는 쉼표(박자 변경 후)는 지운다.
 *  - 일부만 남은 잇단음표 묶음은 지운 뒤 다시 채운다.
 */
export function restFill(p: Project, ids: IdGenerator): Command[] {
  const tl = buildTimeline(p);
  const commands: Command[] = [];
  for (const part of p.parts)
    for (const staff of part.staves)
      for (const voice of staff.voices) {
        const byMeasure = new Map<Id, VoiceEvent[]>();
        for (const e of voice.events) {
          const list = byMeasure.get(e.position.measureId) ?? [];
          list.push(e);
          byMeasure.set(e.position.measureId, list);
        }
        // 잇단음표 묶음 완전성 (묶음 전체 기준)
        const groups = new Map<Id, VoiceEvent[]>();
        for (const e of voice.events)
          if (e.tupletGroupId) groups.set(e.tupletGroupId, [...(groups.get(e.tupletGroupId) ?? []), e]);
        const broken = new Set<Id>();
        for (const [gid, members] of groups) {
          const t = members[0]!.duration.tuplet;
          const total = members.reduce((s, e) => add(s, durationLength(e.duration)), ZERO);
          const expected = t ? frac(t.normal * baseLength(members[0]!.duration.value).n, baseLength(members[0]!.duration.value).d) : total;
          if (!t || cmp(total, expected) < 0) broken.add(gid);
        }
        for (const [mid, list] of byMeasure) {
          const mi = tl.measureIndex.get(mid);
          if (mi === undefined) continue;
          const L = tl.measureLengths[mi]!;
          const remove = new Set<Id>();
          // 온전한 잇단음표 묶음은 쉼표뿐이어도 내용으로 본다(방금 만든 빈 셋잇단 등).
          const intactTuplet = (e: VoiceEvent) => !!e.tupletGroupId && !broken.has(e.tupletGroupId);
          const hasChord = list.some((e) => (e.kind === "chord" && !(e.tupletGroupId && broken.has(e.tupletGroupId))) || intactTuplet(e));
          for (const e of list) {
            const end = add(e.position.offset, durationLength(e.duration));
            if (e.tupletGroupId && broken.has(e.tupletGroupId)) remove.add(e.id);
            else if (e.kind === "rest" && !intactTuplet(e) && (!hasChord || gt(end, L))) remove.add(e.id);
          }
          for (const id of remove) commands.push({ type: "deleteEvent", eventId: id, remove: true });
          if (!hasChord) continue;
          const kept = list
            .filter((e) => !remove.has(e.id))
            .sort((a, b) => cmp(a.position.offset, b.position.offset));
          let at: Fraction = ZERO;
          const gaps: [Fraction, Fraction][] = [];
          for (const e of kept) {
            if (lt(at, e.position.offset)) gaps.push([at, e.position.offset]);
            const end = add(e.position.offset, durationLength(e.duration));
            if (gt(end, at)) at = end;
          }
          if (lt(at, L)) gaps.push([at, L]);
          for (const [s, e] of gaps)
            for (const r of decomposeRests(s, e))
              commands.push({
                type: "insertEvent",
                voiceId: voice.id,
                event: { id: ids(), kind: "rest", position: { measureId: mid, offset: r.offset }, duration: { value: r.value, dots: 0 } },
              });
        }
      }
  return commands;
}

/**
 * 명령을 임시로 적용해 본 뒤 쉼표 정리 명령을 덧붙인다.
 * 편집기의 모든 변경은 이 함수를 거쳐 하나의 트랜잭션이 된다.
 */
export function withRestFill(p: Project, commands: Command[], ids: IdGenerator): EditResult & { ok: true } | { ok: false; message: string } {
  let tentative: Project;
  try {
    tentative = produce(p, (d) => {
      for (const c of commands) applyCommand(d, c);
    });
  } catch (e) {
    if (e instanceof CommandError || e instanceof RangeError) return { ok: false, message: e.message };
    throw e;
  }
  try {
    return { ok: true, commands: [...commands, ...restFill(tentative, ids), ...tieCleanup(tentative)] };
  } catch {
    // 시간축이 깨진 경우(검증 단계에서 거부됨) 정리 없이 넘긴다.
    return { ok: true, commands };
  }
}

// ───────────── 음높이 ─────────────

/** 문자 입력(A~G)의 옥타브: 직전 음과 가장 가까운 옥타브, 없으면 음자리표 가운데. 조표의 변화량을 적용한다. */
export function pitchForLetter(p: Project, cursor: Cursor, step: Step): Pitch {
  const loc = locateVoice(p, cursor.voiceId);
  if (!loc) throw new RangeError("unknown voice");
  const tl = buildTimeline(p);
  const mi = tl.measureIndex.get(cursor.measureId)!;
  const fifths = writtenKeyFifths(tl.keySignatureAt(mi).fifths, loc.part);
  const alter = keySignatureAlter(fifths, step);
  const here = tl.absolute({ measureId: cursor.measureId, offset: cursor.offset });
  let ref: Pick<Pitch, "step" | "octave"> | null = null;
  for (const e of orderedEvents(p, loc.voice)) {
    if (cmp(tl.absolute(e.position), here) >= 0) break;
    if (e.kind === "chord") ref = e.notes[e.notes.length - 1]!.pitch;
  }
  if (!ref) ref = pitchAtStaffPosition(4, clefAt(loc.staff, cursor, tl).clef);
  const refDn = diatonicNumber(ref);
  let best = 4;
  let bestDist = Infinity;
  for (let o = 0; o <= 8; o++) {
    const d = Math.abs(diatonicNumber({ step, octave: o }) - refDn);
    if (d < bestDist) {
      best = o;
      bestDist = d;
    }
  }
  return { step, alter, octave: best };
}

/** 반음 이동. 조표에 있는 철자를 우선하고, 없으면 위로는 #, 아래로는 ♭로 적는다. */
export function shiftSemitone(pitch: Pitch, semitones: number, keyFifths: number): Pitch {
  const midi = toMidi(pitch) + semitones;
  const candidates: Pitch[] = [];
  for (const step of STEPS)
    for (const alter of [-1, 0, 1]) {
      for (const octave of [pitch.octave - 1, pitch.octave, pitch.octave + 1]) {
        const c = { step, alter, octave };
        if (toMidi(c) === midi) candidates.push(c);
      }
    }
  const inKey = candidates.find((c) => keySignatureAlter(keyFifths, c.step) === c.alter);
  if (inKey) return inKey;
  const natural = candidates.find((c) => c.alter === 0);
  if (natural) return natural;
  return candidates.find((c) => c.alter === (semitones > 0 ? 1 : -1)) ?? candidates[0]!;
}

// ───────────── 입력 동작 ─────────────

function measureLength(p: Project, measureId: Id): Fraction {
  const tl = buildTimeline(p);
  return tl.measureLengths[tl.measureIndex.get(measureId)!]!;
}

/**
 * 이벤트를 (마디 번호, 오프셋)에 덮어써 넣는 명령. 마디선을 넘으면 나누고 붙임줄로 잇는다.
 * 넣은 뒤의 다음 위치(마디를 꽉 채우면 다음 마디 시작, 없으면 마디 추가)를 함께 돌려준다.
 */
function placeEvent(
  p: Project,
  voiceId: Id,
  measureIndex: number,
  offset: Fraction,
  content: { kind: "rest" } | { kind: "chord"; notes: Omit<Note, "id">[]; noteIds?: Id[]; marks?: EventMark[] },
  duration: Duration,
  firstId: Id,
  ids: IdGenerator,
): { ok: true; commands: Command[]; next: Cursor; lastId: Id } | { ok: false; message: string } {
  const tl = buildTimeline(p);
  const lengthOf = measureLengthFn(p, tl);
  const pieces = splitAcrossBarlines(measureIndex, offset, duration, lengthOf);
  if (!pieces) return { ok: false, message: "잇단음표는 마디선을 넘을 수 없습니다. 남은 길이 안에 넣으세요." };
  const last = pieces[pieces.length - 1]!;
  let endIndex = last.measureIndex;
  let endOffset = add(last.offset, durationLength(last.duration));
  if (cmp(endOffset, lengthOf(endIndex)) === 0) {
    endIndex++;
    endOffset = ZERO;
  }
  const { commands, measureIds } = ensureMeasures(p, endIndex, ids);
  const events = eventsFromPieces(pieces, measureIds, content, firstId, ids);
  for (const event of events) commands.push({ type: "insertEvent", voiceId, event });
  return { ok: true, commands, next: { voiceId, measureId: measureIds[endIndex]!, offset: endOffset }, lastId: events.at(-1)!.id };
}

/**
 * 커서 위치에 음표(화음) 또는 쉼표를 넣고 커서를 다음 위치로 옮긴다.
 * 마디에 남은 길이보다 길면 다음 마디로 넘겨 붙임줄로 잇는다. 마지막 마디를 넘으면 마디를 추가한다.
 */
export function enterAtCursor(
  p: Project,
  cursor: Cursor,
  content: { kind: "rest" } | { kind: "chord"; pitches: Pitch[] },
  duration: Duration,
  ids: IdGenerator,
): EditResult {
  const mi = p.measures.findIndex((m) => m.id === cursor.measureId);
  if (mi < 0) return fail("마디를 찾을 수 없습니다.");
  const member = tupletMemberAt(p, cursor);
  // 음높이 없는 타악기: 어느 음을 넣어도 악기의 표시 위치 한 음이 된다.
  const vloc = locateVoice(p, cursor.voiceId);
  if (content.kind === "chord" && vloc?.part.instrument.unpitched)
    content = { kind: "chord", pitches: [normalizeForInstrument(vloc.part.instrument, content.pitches[0]!)] };
  if (member) return enterIntoTuplet(p, cursor, member, content, ids);
  const id = ids();
  const placed = placeEvent(
    p,
    cursor.voiceId,
    mi,
    cursor.offset,
    content.kind === "rest" ? content : { kind: "chord", notes: content.pitches.map((pitch) => ({ pitch })) },
    duration,
    id,
    ids,
  );
  if (!placed.ok) return placed;
  const r = withRestFill(p, placed.commands, ids);
  if (!r.ok) return r;
  // 나뉘었으면 마지막 조각을 선택한다: 이어서 T를 누르면 그 끝에서 붙임줄이 이어진다.
  return { ok: true, commands: r.commands, cursor: placed.next, selectEventId: placed.lastId };
}

// ───────────── 잇단음표 ─────────────

/** 커서 위치에서 시작하는 잇단음표 묶음 구성원. */
function tupletMemberAt(p: Project, cursor: Cursor): VoiceEvent | null {
  const loc = locateVoice(p, cursor.voiceId);
  if (!loc) return null;
  return (
    loc.voice.events.find(
      (e) => e.tupletGroupId && e.position.measureId === cursor.measureId && cmp(e.position.offset, cursor.offset) === 0,
    ) ?? null
  );
}

/** 잇단음표 안 입력: 그 자리 구성원의 길이·묶음을 그대로 쓰고 내용만 바꾼다. */
function enterIntoTuplet(
  p: Project,
  cursor: Cursor,
  member: VoiceEvent,
  content: { kind: "rest" } | { kind: "chord"; pitches: Pitch[] },
  ids: IdGenerator,
): EditResult {
  const id = ids();
  const base = { id, position: member.position, duration: member.duration, tupletGroupId: member.tupletGroupId! };
  const event: VoiceEvent =
    content.kind === "rest" ? { ...base, kind: "rest" } : { ...base, kind: "chord", notes: content.pitches.map((pitch) => ({ id: ids(), pitch })) };
  const commands: Command[] = [{ type: "insertEvent", voiceId: cursor.voiceId, event }];
  const L = measureLength(p, cursor.measureId);
  const end = add(cursor.offset, durationLength(member.duration));
  let next: Cursor = { ...cursor, offset: end };
  if (cmp(end, L) === 0) {
    const mi = p.measures.findIndex((m) => m.id === cursor.measureId);
    const { commands: add_, measureIds } = ensureMeasures(p, mi + 1, ids);
    commands.push(...add_);
    next = { ...cursor, measureId: measureIds[mi + 1]!, offset: ZERO };
  }
  const r = withRestFill(p, commands, ids);
  if (!r.ok) return r;
  return { ok: true, commands: r.commands, cursor: next, selectEventId: id };
}

export interface TupletRatioInput {
  actual: number;
  normal: number;
}

/**
 * 잇단음표 만들기. span(입력 길이) 동안 actual개의 음을 넣는 묶음을 쉼표로 만든다.
 * 구성원 음표 종류 = span ÷ normal (점 없는 음표여야 한다).
 *  예) 4분음표 span + 3:2 → 8분 셋잇단음표, 점4분 span + 2:3 → 8분 두잇단음표, 4분 span + 5:4 → 16분 다섯잇단음표.
 * 커서는 묶음 처음에 두어 이어서 음을 입력하면 구성원을 하나씩 채운다.
 */
export function createTuplet(p: Project, cursor: Cursor, span: Duration, ratio: TupletRatioInput, ids: IdGenerator): EditResult {
  const { actual, normal } = ratio;
  if (!Number.isInteger(actual) || !Number.isInteger(normal) || actual < 2 || normal < 1 || actual > 32 || normal > 32 || actual === normal)
    return fail("잇단음표 비율이 올바르지 않습니다.");
  if (span.tuplet) return fail("잇단음표 안에 잇단음표를 넣는 기능(중첩)은 아직 지원하지 않습니다.");
  const spanLen = durationLength(span);
  const memberLen = frac(spanLen.n, spanLen.d * normal);
  const value = (["whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th"] as NoteValue[]).find((v) => cmp(baseLength(v), memberLen) === 0);
  if (!value) return fail(`이 길이로는 ${actual}:${normal} 잇단음표를 만들 수 없습니다. 다른 음길이를 고르세요.`);
  const L = measureLength(p, cursor.measureId);
  if (gt(add(cursor.offset, spanLen), L)) return fail("잇단음표가 마디선을 넘습니다. 남은 길이 안에서 만드세요.");
  const gid = ids();
  const duration: Duration = { value, dots: 0, tuplet: { actual, normal } };
  const each = durationLength(duration);
  const commands: Command[] = [];
  let at = cursor.offset;
  let firstId = "";
  for (let k = 0; k < actual; k++) {
    const id = ids();
    if (k === 0) firstId = id;
    commands.push({
      type: "insertEvent",
      voiceId: cursor.voiceId,
      event: { id, kind: "rest", position: { measureId: cursor.measureId, offset: at }, duration, tupletGroupId: gid },
    });
    at = add(at, each);
  }
  const r = withRestFill(p, commands, ids);
  if (!r.ok) return r;
  return { ok: true, commands: r.commands, cursor, selectEventId: firstId };
}

/** 잇단음표 묶음을 통째로 지운다 (안의 음표 포함). 빈 시간은 일반 쉼표로 채운다. */
export function removeTuplet(p: Project, eventId: Id, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc?.event.tupletGroupId) return fail("잇단음표를 선택하세요.");
  const gid = loc.event.tupletGroupId;
  const members = loc.voice.events.filter((e) => e.tupletGroupId === gid);
  const r = withRestFill(p, members.map((e) => ({ type: "deleteEvent", eventId: e.id, remove: true }) as Command), ids);
  if (!r.ok) return r;
  return { ok: true, commands: r.commands, cursor: { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: members.reduce((m, e) => (lt(e.position.offset, m) ? e.position.offset : m), loc.event.position.offset) } };
}

/**
 * 붙임줄 켜기·끄기 (T 키).
 *  - 대상 음(noteId가 없으면 화음 전체) 중 하나라도 붙임줄이 있으면 모두 끈다.
 *  - 바로 다음 이벤트에 같은 음이 있으면 그 음들에 붙임줄을 단다.
 *  - 없으면 바로 뒤에 같은 음을 inputDuration 길이로 덮어써 넣고 잇는다(마디선을 넘으면 나눈다).
 */
export function toggleTie(p: Project, eventId: Id, noteId: Id | null, inputDuration: Duration, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc || loc.event.kind !== "chord") return fail("붙임줄을 달 음표를 선택하세요.");
  const event = loc.event;
  const targets = noteId ? event.notes.filter((n) => n.id === noteId) : event.notes;
  if (targets.length === 0) return fail("선택한 음을 찾을 수 없습니다.");
  if (targets.some((n) => n.tieToNext)) {
    return {
      ok: true,
      commands: targets.filter((n) => n.tieToNext).map((n) => ({ type: "updateNote", noteId: n.id, patch: { tieToNext: false } })),
      selectEventId: eventId,
    };
  }
  const tl = buildTimeline(p);
  const endAbs = add(tl.absolute(event.position), durationLength(event.duration));
  const next = orderedEvents(p, loc.voice).find((e) => cmp(tl.absolute(e.position), endAbs) === 0);
  if (next?.kind === "chord") {
    const matched = targets.filter((n) => next.notes.some((m) => toMidi(m.pitch) === toMidi(n.pitch)));
    if (matched.length > 0)
      return {
        ok: true,
        commands: matched.map((n) => ({ type: "updateNote", noteId: n.id, patch: { tieToNext: true } })),
        selectEventId: eventId,
      };
  }
  // 다음 음을 새로 만든다.
  let mi = tl.measureIndex.get(event.position.measureId)!;
  let offset = add(event.position.offset, durationLength(event.duration));
  if (cmp(offset, tl.measureLengths[mi]!) === 0) {
    mi++;
    offset = ZERO;
  }
  const id = ids();
  const placed = placeEvent(p, loc.voice.id, mi, offset, { kind: "chord", notes: targets.map((n) => ({ pitch: n.pitch })) }, inputDuration, id, ids);
  if (!placed.ok) return placed;
  const ties: Command[] = targets.map((n) => ({ type: "updateNote", noteId: n.id, patch: { tieToNext: true } }));
  const r = withRestFill(p, [...placed.commands, ...ties], ids);
  if (!r.ok) return r;
  return { ok: true, commands: r.commands, cursor: placed.next, selectEventId: placed.lastId };
}

/** 선택한 이벤트에 음을 더해 화음으로 만든다. 쉼표면 음표가 된다. */
export function addPitchToEvent(p: Project, eventId: Id, pitch: Pitch, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc) return fail("선택한 음표를 찾을 수 없습니다.");
  if (loc.part.instrument.unpitched) {
    if (loc.event.kind === "chord") return fail("음높이 없는 타악기는 화음을 만들 수 없습니다.");
    pitch = normalizeForInstrument(loc.part.instrument, pitch);
  }
  if (loc.event.kind === "chord" && loc.event.notes.some((n) => toMidi(n.pitch) === toMidi(pitch) && n.pitch.step === pitch.step))
    return fail("이미 화음에 있는 음입니다.");
  const r = withRestFill(p, [{ type: "addNoteToChord", eventId, note: { id: ids(), pitch } }], ids);
  return r.ok ? { ...r, selectEventId: eventId } : r;
}

/**
 * 길이 변경. 길어지면 뒤 음표를 덮어쓰고, 짧아지면 남는 시간을 쉼표로 채운다. 잇단음표 구성원은 바꿀 수 없다.
 * 마디선을 넘으면 다음 마디로 나누어 붙임줄로 잇는다.
 */
export function changeDuration(p: Project, eventId: Id, duration: Duration, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc) return fail("선택한 음표를 찾을 수 없습니다.");
  const e = loc.event;
  if (e.tupletGroupId) return fail("잇단음표 안 음표의 길이는 바꿀 수 없습니다. 잇단음표를 지운 뒤 다시 입력하세요.");
  const mi = p.measures.findIndex((m) => m.id === e.position.measureId);
  const content =
    e.kind === "rest"
      ? ({ kind: "rest" } as const)
      : { kind: "chord" as const, notes: e.notes.map(({ id: _id, ...n }) => n), noteIds: e.notes.map((n) => n.id), marks: e.marks };
  const placed = placeEvent(p, loc.voice.id, mi, e.position.offset, content, duration, eventId, ids);
  if (!placed.ok) return placed;
  const r = withRestFill(p, [{ type: "deleteEvent", eventId, remove: true }, ...placed.commands], ids);
  return r.ok ? { ...r, selectEventId: eventId } : r;
}

/** 음표를 쉼표로 바꾼다 (뒤 음표 위치 유지). 쉼표를 지우면 변화 없음. */
export function deleteEvent(p: Project, eventId: Id, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc) return fail("선택한 음표를 찾을 수 없습니다.");
  if (loc.event.kind === "rest") return { ok: true, commands: [] };
  const r = withRestFill(p, [{ type: "deleteEvent", eventId }], ids);
  return r.ok ? { ...r, selectEventId: eventId } : r;
}

/** 화음 안의 한 음만 지운다. 마지막 음이면 쉼표가 된다. */
export function deleteNote(p: Project, noteId: Id, ids: IdGenerator): EditResult {
  const loc = locateNote(p, noteId);
  if (!loc) return fail("선택한 음을 찾을 수 없습니다.");
  const r = withRestFill(p, [{ type: "removeNoteFromChord", eventId: loc.event.id, noteId }], ids);
  return r.ok ? { ...r, selectEventId: loc.event.id } : r;
}

function shiftCommands(p: Project, eventId: Id, semitones: number): Command[] | null {
  const loc = locateEvent(p, eventId);
  if (!loc || loc.event.kind !== "chord") return null;
  const tl = buildTimeline(p);
  const fifths = writtenKeyFifths(tl.keySignatureAt(tl.measureIndex.get(loc.event.position.measureId)!).fifths, loc.part);
  return loc.event.notes.map((n) => ({
    type: "updateNote",
    noteId: n.id,
    patch: {
      pitch:
        Math.abs(semitones) === 12
          ? transposePitch(n.pitch, { diatonic: Math.sign(semitones) * 7, chromatic: semitones })
          : shiftSemitone(n.pitch, semitones, fifths),
    },
  }));
}

/**
 * 선택한 이벤트들의 모든 음을 반음 또는 옥타브 단위로 옮긴다.
 * 붙임줄로 이어진 두 음을 함께 옮기면 붙임줄이 유지되고, 한쪽만 옮기면 붙임줄이 지워진다.
 */
export function shiftEvents(p: Project, eventIds: Id[], semitones: number): EditResult {
  // 음높이 없는 타악기 음은 옮기지 않는다(선택에 섞여 있으면 나머지만 옮긴다).
  if (eventIds.length && eventIds.every((id) => locateEvent(p, id)?.part.instrument.unpitched)) return fail("음높이 없는 타악기 음은 옮길 수 없습니다.");
  eventIds = eventIds.filter((id) => !locateEvent(p, id)?.part.instrument.unpitched);
  const commands = eventIds.flatMap((id) => shiftCommands(p, id, semitones) ?? []);
  if (!commands.length) return fail("음표를 선택하세요.");
  return { ok: true, commands: [...commands, ...tieCleanupAfter(p, commands)], selectEventId: eventIds.at(-1)! };
}

export function shiftEvent(p: Project, eventId: Id, semitones: number): EditResult {
  return shiftEvents(p, [eventId], semitones);
}

/** 음높이만 바꾸는 명령 뒤에 끊어진 붙임줄 정리 명령을 덧붙인다 (쉼표는 바뀌지 않으므로 채우지 않는다). */
function tieCleanupAfter(p: Project, commands: Command[]): Command[] {
  const tentative = produce(p, (d) => {
    for (const c of commands) applyCommand(d, c);
  });
  return tieCleanup(tentative);
}

/** 임시표 지정: 선택한 이벤트들의 모든 음의 변화량을 바꾼다 (-2~2). */
export function setAlterMany(p: Project, eventIds: Id[], alter: number): EditResult {
  if (eventIds.length && eventIds.every((id) => locateEvent(p, id)?.part.instrument.unpitched)) return fail("음높이 없는 타악기에는 임시표를 붙일 수 없습니다.");
  eventIds = eventIds.filter((id) => !locateEvent(p, id)?.part.instrument.unpitched);
  const commands: Command[] = [];
  for (const id of eventIds) {
    const loc = locateEvent(p, id);
    if (loc?.event.kind === "chord")
      for (const n of loc.event.notes) commands.push({ type: "updateNote", noteId: n.id, patch: { pitch: { ...n.pitch, alter } } });
  }
  if (!commands.length) return fail("음표를 선택하세요.");
  return { ok: true, commands: [...commands, ...tieCleanupAfter(p, commands)], selectEventId: eventIds.at(-1)! };
}

export function setAlter(p: Project, eventId: Id, alter: number): EditResult {
  return setAlterMany(p, [eventId], alter);
}

/** 같은 성부의 이전·다음 이벤트. */
export function neighborEvent(p: Project, eventId: Id, dir: 1 | -1): VoiceEvent | null {
  const loc = locateEvent(p, eventId);
  if (!loc) return null;
  const list = orderedEvents(p, loc.voice);
  const i = list.findIndex((e) => e.id === eventId);
  return list[i + dir] ?? null;
}

// ───────────── 성부 ─────────────

/** 오선의 n번 성부(1~4). 없으면 만드는 명령을 함께 돌려준다. */
export function voiceForStaff(p: Project, staffId: Id, number: number, ids: IdGenerator): { voiceId: Id; commands: Command[] } | null {
  if (!Number.isInteger(number) || number < 1 || number > 4) return null;
  for (const part of p.parts)
    for (const staff of part.staves)
      if (staff.id === staffId) {
        const v = staff.voices.find((x) => x.number === number);
        if (v) return { voiceId: v.id, commands: [] };
        const voiceId = ids();
        return { voiceId, commands: [{ type: "addVoice", staffId, voice: { id: voiceId, number, events: [] } }] };
      }
  return null;
}

// ───────────── 마디·시간축 ─────────────

export function appendMeasures(p: Project, count: number, ids: IdGenerator): EditResult {
  return { ok: true, commands: [{ type: "insertMeasures", index: p.measures.length, measures: Array.from({ length: count }, () => ({ id: ids() })) }] };
}

export function insertMeasureBefore(p: Project, measureId: Id, ids: IdGenerator): EditResult {
  const i = p.measures.findIndex((m) => m.id === measureId);
  if (i < 0) return fail("마디를 찾을 수 없습니다.");
  return { ok: true, commands: [{ type: "insertMeasures", index: i, measures: [{ id: ids() }] }] };
}

export function deleteMeasures(p: Project, measureIds: Id[]): EditResult {
  if (measureIds.length >= p.measures.length) return fail("마디를 모두 지울 수는 없습니다.");
  return { ok: true, commands: [{ type: "deleteMeasures", measureIds }] };
}

export function changeTimeSignature(p: Project, measureId: Id, numerator: number, denominator: number, ids: IdGenerator): EditResult {
  const set = { type: "setTimeSignature" as const, id: ids(), measureId, numerator, denominator };
  const rebar = rebarCommands(p, set, ids);
  if (!rebar.ok) return rebar;
  return withRestFill(p, rebar.commands.length ? rebar.commands : [set], ids);
}

export function changeKeySignature(p: Project, measureId: Id, fifths: number, mode: "major" | "minor", ids: IdGenerator): EditResult {
  return { ok: true, commands: [{ type: "setKeySignature", id: ids(), measureId, fifths, mode }] };
}

/** MIDI 번호 → 조표에 맞는 철자 (가상 건반 입력용). 조표에 없는 검은건반은 #으로 적는다(조표가 ♭계열이면 ♭). */
export function spellMidi(midi: number, keyFifths: number): Pitch {
  const octave = Math.floor(midi / 12) - 1;
  const candidates: Pitch[] = [];
  for (const step of STEPS)
    for (const alter of [-1, 0, 1])
      for (const o of [octave - 1, octave, octave + 1]) {
        const c = { step, alter, octave: o };
        if (toMidi(c) === midi) candidates.push(c);
      }
  const inKey = candidates.find((c) => keySignatureAlter(keyFifths, c.step) === c.alter);
  if (inKey) return inKey;
  const natural = candidates.find((c) => c.alter === 0);
  if (natural) return natural;
  return candidates.find((c) => c.alter === (keyFifths < 0 ? -1 : 1)) ?? candidates[0]!;
}

// ───────────── 빔·성부 표시 ─────────────

/**
 * 수동 빔. selection은 같은 성부의 이벤트들(곡 순서 무관).
 *  - "join": 둘 이상이면 선택한 음들을 하나의 빔으로(첫 음 뒤부터 "앞과 잇기"), 하나면 바로 앞 음과 잇는다.
 *  - "break": 선택한 각 음에서 빔을 끊고 새로 시작한다.
 *  - "auto": 지정을 지우고 자동 규칙으로 되돌린다.
 */
export function setBeamMode(p: Project, eventIds: Id[], mode: "auto" | "break" | "join"): EditResult {
  const locs = eventIds.map((id) => locateEvent(p, id)).filter((l): l is EventLocation => !!l);
  if (!locs.length) return fail("음표를 선택하세요.");
  const ordered = orderedEvents(p, locs[0]!.voice).filter((e) => eventIds.includes(e.id));
  const targets = mode === "join" && ordered.length > 1 ? ordered.slice(1) : ordered;
  const commands: Command[] = targets
    .filter((e) => (mode === "auto" ? !!e.beam : e.beam !== mode))
    .map((e) => ({ type: "setBeam", eventId: e.id, beam: mode }));
  return { ok: true, commands, selectEventId: eventIds.at(-1)! };
}

export function setVoiceHideRests(p: Project, voiceId: Id, hide: boolean): EditResult {
  const loc = locateVoice(p, voiceId);
  if (!loc) return fail("성부를 찾을 수 없습니다.");
  if (!!loc.voice.hideRests === hide) return { ok: true, commands: [] };
  return { ok: true, commands: [{ type: "setVoiceHideRests", voiceId, hide }] };
}

// ───────────── 잇단음표 묶음 길이 ─────────────

/**
 * 잇단음표 묶음 전체의 길이(span)를 바꾼다. 구성원 길이는 같은 비율로 늘이거나 줄인다.
 *  예) 8분 셋잇단(4분 길이) → span 2분 → 4분 셋잇단.
 * 늘어나면 뒤 음표를 덮어쓰고, 줄면 빈 곳을 쉼표로 채운다. 마디선을 넘으면 거부한다.
 */
export function changeTupletSpan(p: Project, eventId: Id, span: Duration, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc?.event.tupletGroupId) return fail("잇단음표를 선택하세요.");
  if (span.tuplet) return fail("잇단음표 길이로는 쓸 수 없는 길이입니다.");
  const gid = loc.event.tupletGroupId;
  const members = loc.voice.events.filter((e) => e.tupletGroupId === gid).sort((a, b) => cmp(a.position.offset, b.position.offset));
  const oldSpan = members.reduce((s, e) => add(s, durationLength(e.duration)), ZERO);
  const newSpan = durationLength(span);
  if (cmp(oldSpan, newSpan) === 0) return { ok: true, commands: [], selectEventId: eventId };
  const factor = frac(newSpan.n * oldSpan.d, newSpan.d * oldSpan.n);
  const VALUES = ["whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th"] as NoteValue[];
  const scaled: Duration[] = [];
  for (const e of members) {
    const b = baseLength(e.duration.value);
    const target = frac(b.n * factor.n, b.d * factor.d);
    const value = VALUES.find((v) => cmp(baseLength(v), target) === 0);
    if (!value) return fail("이 길이로는 잇단음표를 늘이거나 줄일 수 없습니다. 2배·절반 단위로 바꾸세요.");
    scaled.push({ ...e.duration, value });
  }
  const start = members[0]!.position.offset;
  const L = measureLength(p, members[0]!.position.measureId);
  if (gt(add(start, newSpan), L)) return fail("잇단음표가 마디선을 넘습니다.");
  const commands: Command[] = members.map((e) => ({ type: "deleteEvent", eventId: e.id, remove: true }));
  let at = start;
  members.forEach((e, i) => {
    const event = { ...e, position: { measureId: e.position.measureId, offset: at }, duration: scaled[i]! } as VoiceEvent;
    commands.push({ type: "insertEvent", voiceId: loc.voice.id, event });
    at = add(at, durationLength(scaled[i]!));
  });
  const r = withRestFill(p, commands, ids);
  return r.ok ? { ...r, selectEventId: eventId } : r;
}

// ───────────── 다른 성부로 옮기기 ─────────────

/**
 * 선택한 음표를 같은 오선의 다른 성부(1~4)로 옮긴다. 대상 성부가 없으면 만든다.
 *  - 원래 자리는 쉼표가 된다(성부 2~4에서 음표가 모두 빠진 마디는 쉼표도 지워진다).
 *  - 대상 성부의 같은 시간 자리에 있던 것은 덮어쓴다.
 *  - 잇단음표는 묶음 전체를 옮긴다. 쉼표만 고른 경우는 옮길 것이 없다.
 *  - 붙임줄은 같은 성부 안에서만 유지된다(성부가 갈리면 정리 단계에서 지워진다).
 */
export function moveToVoice(p: Project, eventIds: Id[], number: number, ids: IdGenerator): EditResult {
  if (!Number.isInteger(number) || number < 1 || number > 4) return fail("성부 번호는 1~4입니다.");
  const picked = new Map<Id, EventLocation>();
  for (const id of eventIds) {
    const loc = locateEvent(p, id);
    if (!loc || loc.voice.number === number) continue;
    if (loc.event.tupletGroupId) {
      for (const e of loc.voice.events)
        if (e.tupletGroupId === loc.event.tupletGroupId) picked.set(e.id, { ...loc, event: e });
    } else if (loc.event.kind === "chord") picked.set(id, loc);
  }
  if (!picked.size) return fail("옮길 음표를 선택하세요 (이미 그 성부에 있거나 쉼표만 골랐습니다).");
  const pre: Command[] = [];
  const del: Command[] = [];
  const ins: Command[] = [];
  const targetOf = new Map<Id, Id>();
  const groupMap = new Map<Id, Id>();
  const selected: Id[] = [];
  for (const [id, loc] of picked) {
    let target = targetOf.get(loc.staff.id);
    if (!target) {
      const v = voiceForStaff(p, loc.staff.id, number, ids)!;
      pre.push(...v.commands);
      target = v.voiceId;
      targetOf.set(loc.staff.id, target);
    }
    const e = loc.event;
    let moved: VoiceEvent;
    if (e.tupletGroupId) {
      del.push({ type: "deleteEvent", eventId: id, remove: true });
      const g = groupMap.get(e.tupletGroupId) ?? ids();
      groupMap.set(e.tupletGroupId, g);
      moved = { ...e, id: ids(), tupletGroupId: g } as VoiceEvent;
    } else {
      del.push({ type: "deleteEvent", eventId: id });
      const { beam: _b, ...rest } = e;
      void _b;
      moved = { ...rest, id: ids() } as VoiceEvent;
    }
    ins.push({ type: "insertEvent", voiceId: target, event: moved });
    if (moved.kind === "chord") selected.push(moved.id);
  }
  const r = withRestFill(p, [...pre, ...del, ...ins], ids);
  if (!r.ok) return r;
  return { ok: true, commands: r.commands, selectEventId: selected.at(-1) };
}
