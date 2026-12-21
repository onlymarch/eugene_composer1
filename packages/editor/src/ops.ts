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
 *  - 음표가 하나도 없는 성부·마디의 쉼표는 지운다 (온쉼표 마디로 표시됨).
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
          const hasChord = list.some((e) => e.kind === "chord" && !(e.tupletGroupId && broken.has(e.tupletGroupId)));
          for (const e of list) {
            const end = add(e.position.offset, durationLength(e.duration));
            if (e.tupletGroupId && broken.has(e.tupletGroupId)) remove.add(e.id);
            else if (e.kind === "rest" && (!hasChord || gt(end, L))) remove.add(e.id);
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
  content: { kind: "rest" } | { kind: "chord"; notes: Omit<Note, "id">[]; noteIds?: Id[] },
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
  if (loc.event.kind === "chord" && loc.event.notes.some((n) => toMidi(n.pitch) === toMidi(pitch) && n.pitch.step === pitch.step))
    return fail("이미 화음에 있는 음입니다.");
  const r = withRestFill(p, [{ type: "addNoteToChord", eventId, note: { id: ids(), pitch } }], ids);
  return r.ok ? { ...r, selectEventId: eventId } : r;
}

/**
 * 길이 변경. 길어지면 뒤 음표를 덮어쓰고, 짧아지면 남는 시간을 쉼표로 채운다. 잇단음표 정보는 지운다.
 * 마디선을 넘으면 다음 마디로 나누어 붙임줄로 잇는다.
 */
export function changeDuration(p: Project, eventId: Id, duration: Duration, ids: IdGenerator): EditResult {
  const loc = locateEvent(p, eventId);
  if (!loc) return fail("선택한 음표를 찾을 수 없습니다.");
  const e = loc.event;
  const mi = p.measures.findIndex((m) => m.id === e.position.measureId);
  const content =
    e.kind === "rest"
      ? ({ kind: "rest" } as const)
      : { kind: "chord" as const, notes: e.notes.map(({ id: _id, ...n }) => n), noteIds: e.notes.map((n) => n.id) };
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
