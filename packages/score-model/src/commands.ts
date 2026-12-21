import type { Draft } from "immer";
import { type Clef } from "./clef.js";
import { type Duration, durationLength } from "./duration.js";
import { type Fraction, add, cmp, gt, isZero, lt, ZERO } from "./fraction.js";
import { type Interval, transposePitch } from "./pitch.js";
import { type EventMark, type MeasureStructure, markPositions, type StaffMark } from "./marks.js";
import type {
  Id,
  Measure,
  Note,
  Part,
  Position,
  Project,
  Staff,
  Voice,
  VoiceEvent,
} from "./types.js";

/**
 * 편집 명령. 모든 변경은 이 명령으로만 일어난다.
 *
 * 설계 규칙:
 *  - 명령은 JSON으로 직렬화할 수 있는 평범한 객체다. 새 객체의 ID도 명령 안에 들어 있다.
 *    따라서 같은 명령을 같은 상태에 적용하면 항상 같은 결과가 나온다(재실행·협업 동기화 가능).
 *  - AI 제안(ScoreProposal)의 operations도 이 명령 목록을 그대로 사용한다.
 *  - 명령은 구조적 오류(없는 ID 등)만 직접 거부하고, 음악적 무결성은 validate가 판정한다.
 */
export type Command =
  | { type: "setTitle"; title: string }
  | { type: "setComposer"; composer: string }
  | { type: "insertMeasures"; index: number; measures: Measure[] }
  | { type: "deleteMeasures"; measureIds: Id[] }
  | { type: "setTimeSignature"; id: Id; measureId: Id; numerator: number; denominator: number }
  | { type: "removeTimeSignature"; measureId: Id }
  | { type: "setKeySignature"; id: Id; measureId: Id; fifths: number; mode: "major" | "minor" | "none" }
  | { type: "removeKeySignature"; measureId: Id }
  | { type: "setTempo"; id: Id; position: Position; bpm: number; beatUnit: Fraction; text?: string }
  | { type: "removeTempo"; eventId: Id }
  | { type: "setClef"; id: Id; staffId: Id; position: Position; clef: Clef }
  | { type: "removeClef"; eventId: Id }
  | { type: "addPart"; part: Part; index?: number }
  | { type: "removePart"; partId: Id }
  | { type: "movePart"; partId: Id; toIndex: number }
  /** 화면 배치 설정 (M3). noteSpacing이 undefined거나 1이면 자동으로 되돌린다. */
  | { type: "setLayout"; noteSpacing?: number }
  /** 파트 이름·약칭 바꾸기 (M3-c). */
  | { type: "renamePart"; partId: Id; name: string; abbreviation: string }
  | { type: "addVoice"; staffId: Id; voice: Voice }
  /** 덮어쓰기 입력: 같은 성부에서 새 이벤트와 시간이 겹치는 기존 이벤트를 제거한 뒤 넣는다. */
  | { type: "insertEvent"; voiceId: Id; event: VoiceEvent }
  /** 음표를 같은 길이·같은 ID의 쉼표로 바꾼다 (기본 사보 동작). remove=true면 완전히 제거한다. */
  | { type: "deleteEvent"; eventId: Id; remove?: boolean }
  | { type: "setDuration"; eventId: Id; duration: Duration }
  | { type: "addNoteToChord"; eventId: Id; note: Note }
  | { type: "removeNoteFromChord"; eventId: Id; noteId: Id }
  | { type: "updateNote"; noteId: Id; patch: Partial<Omit<Note, "id">> }
  | { type: "transpose"; eventIds: Id[]; interval: Interval }
  /** 수동 빔 지정. "auto"는 지정을 지운다. */
  | { type: "setBeam"; eventId: Id; beam: "auto" | "break" | "join" }
  | { type: "setVoiceHideRests"; voiceId: Id; hide: boolean }
  /** 화음의 음표 기호 전체를 바꾼다 (빈 배열이면 지운다). */
  | { type: "setEventMarks"; eventId: Id; marks: EventMark[] }
  | { type: "addStaffMark"; staffId: Id; mark: StaffMark }
  | { type: "removeStaffMark"; markId: Id }
  /** 같은 ID의 오선 기호를 통째로 바꾼다 (재마디화로 위치를 옮길 때). */
  | { type: "replaceStaffMark"; mark: StaffMark }
  /** 마디 구조 표시. 값이 undefined인 키는 지운다. */
  | { type: "setMeasureStructure"; measureId: Id; patch: { [K in keyof MeasureStructure]?: MeasureStructure[K] | undefined } };

export class CommandError extends Error {}

type D = Draft<Project>;

function findStaff(p: D, staffId: Id): Draft<Staff> {
  for (const part of p.parts) for (const s of part.staves) if (s.id === staffId) return s;
  throw new CommandError(`Unknown staff ${staffId}`);
}

function findVoice(p: D, voiceId: Id): Draft<Voice> {
  for (const part of p.parts)
    for (const s of part.staves) for (const v of s.voices) if (v.id === voiceId) return v;
  throw new CommandError(`Unknown voice ${voiceId}`);
}

function findEvent(p: D, eventId: Id): { voice: Draft<Voice>; index: number } {
  for (const part of p.parts)
    for (const s of part.staves)
      for (const v of s.voices) {
        const index = v.events.findIndex((e) => e.id === eventId);
        if (index >= 0) return { voice: v, index };
      }
  throw new CommandError(`Unknown event ${eventId}`);
}

function findNote(p: D, noteId: Id): Draft<Note> {
  for (const part of p.parts)
    for (const s of part.staves)
      for (const v of s.voices)
        for (const e of v.events)
          if (e.kind === "chord") {
            const n = e.notes.find((x) => x.id === noteId);
            if (n) return n;
          }
  throw new CommandError(`Unknown note ${noteId}`);
}

function requireMeasure(p: D, measureId: Id): number {
  const i = p.measures.findIndex((m) => m.id === measureId);
  if (i < 0) throw new CommandError(`Unknown measure ${measureId}`);
  return i;
}

const overlaps = (aStart: Fraction, aEnd: Fraction, bStart: Fraction, bEnd: Fraction) =>
  lt(aStart, bEnd) && lt(bStart, aEnd);

/** 시간축 이벤트를 남은 첫 마디로 옮긴다 (첫 마디 삭제 시 시작 박자·조표·음자리표 보존). */
function carryToFirst(p: D, deleted: Set<Id>) {
  const first = p.measures[0]!.id;
  const tl = p.timeline;
  for (const list of [tl.timeSignatures, tl.keySignatures] as const) {
    if (!list.some((e) => e.measureId === first)) {
      // 삭제되는 마디 중 가장 뒤의 이벤트가 새 첫 마디에 적용될 값이다.
      const carried = [...list].reverse().find((e) => deleted.has(e.measureId));
      if (carried) carried.measureId = first;
    }
  }
  if (!tl.tempos.some((t) => t.position.measureId === first && isZero(t.position.offset))) {
    const carried = [...tl.tempos].reverse().find((t) => deleted.has(t.position.measureId));
    if (carried) carried.position = { measureId: first, offset: ZERO };
  }
  for (const part of p.parts)
    for (const s of part.staves) {
      if (!s.clefs.some((c) => c.position.measureId === first && isZero(c.position.offset))) {
        const carried = [...s.clefs].reverse().find((c) => deleted.has(c.position.measureId));
        if (carried) carried.position = { measureId: first, offset: ZERO };
      }
    }
}

/**
 * 명령 하나를 초안(draft)에 적용한다.
 * 명령에 담긴 객체는 복사해서 넣는다: 같은 명령을 시험 적용(produce)한 뒤 다시 적용할 때
 * Immer가 얼린(freeze) 객체를 그대로 쓰면 이후 수정이 실패하기 때문이다.
 */
export function applyCommand(p: D, c: Command): void {
  switch (c.type) {
    case "setTitle":
      p.title = c.title;
      return;
    case "setComposer":
      p.composer = c.composer;
      return;

    case "insertMeasures": {
      if (c.index < 0 || c.index > p.measures.length) throw new CommandError("Measure index out of range");
      p.measures.splice(c.index, 0, ...structuredClone(c.measures));
      // 맨 앞에 넣으면 시작 이벤트를 새 첫 마디로 옮겨 곡 시작 설정을 유지한다.
      if (c.index === 0 && c.measures.length > 0) {
        const oldFirst = p.measures[c.measures.length]!.id;
        const newFirst = c.measures[0]!.id;
        for (const e of [...p.timeline.timeSignatures, ...p.timeline.keySignatures])
          if (e.measureId === oldFirst) e.measureId = newFirst;
        for (const t of p.timeline.tempos)
          if (t.position.measureId === oldFirst && isZero(t.position.offset)) t.position.measureId = newFirst;
        for (const part of p.parts)
          for (const s of part.staves)
            for (const cl of s.clefs)
              if (cl.position.measureId === oldFirst && isZero(cl.position.offset)) cl.position.measureId = newFirst;
      }
      return;
    }

    case "deleteMeasures": {
      const del = new Set(c.measureIds);
      for (const id of del) requireMeasure(p, id);
      if (del.size >= p.measures.length) throw new CommandError("Cannot delete every measure");
      p.measures = p.measures.filter((m) => !del.has(m.id));
      carryToFirst(p, del);
      const tl = p.timeline;
      tl.timeSignatures = tl.timeSignatures.filter((e) => !del.has(e.measureId));
      tl.keySignatures = tl.keySignatures.filter((e) => !del.has(e.measureId));
      tl.tempos = tl.tempos.filter((e) => !del.has(e.position.measureId));
      for (const part of p.parts)
        for (const s of part.staves) {
          s.clefs = s.clefs.filter((e) => !del.has(e.position.measureId));
          if (s.marks) s.marks = s.marks.filter((mk) => !markPositions(mk).some((pos) => del.has(pos.measureId)));
          for (const v of s.voices) v.events = v.events.filter((e) => !del.has(e.position.measureId));
        }
      return;
    }

    case "setTimeSignature": {
      requireMeasure(p, c.measureId);
      const list = p.timeline.timeSignatures;
      const existing = list.find((e) => e.measureId === c.measureId);
      if (existing) {
        existing.numerator = c.numerator;
        existing.denominator = c.denominator;
      } else list.push({ id: c.id, measureId: c.measureId, numerator: c.numerator, denominator: c.denominator });
      return;
    }
    case "removeTimeSignature": {
      if (p.measures[0]?.id === c.measureId) throw new CommandError("The first time signature cannot be removed");
      p.timeline.timeSignatures = p.timeline.timeSignatures.filter((e) => e.measureId !== c.measureId);
      return;
    }
    case "setKeySignature": {
      requireMeasure(p, c.measureId);
      const list = p.timeline.keySignatures;
      const existing = list.find((e) => e.measureId === c.measureId);
      if (existing) {
        existing.fifths = c.fifths;
        existing.mode = c.mode;
      } else list.push({ id: c.id, measureId: c.measureId, fifths: c.fifths, mode: c.mode });
      return;
    }
    case "removeKeySignature": {
      if (p.measures[0]?.id === c.measureId) throw new CommandError("The first key signature cannot be removed");
      p.timeline.keySignatures = p.timeline.keySignatures.filter((e) => e.measureId !== c.measureId);
      return;
    }

    case "setTempo": {
      requireMeasure(p, c.position.measureId);
      const list = p.timeline.tempos;
      const existing = list.find(
        (t) => t.position.measureId === c.position.measureId && cmp(t.position.offset, c.position.offset) === 0,
      );
      const value = { bpm: c.bpm, beatUnit: c.beatUnit, ...(c.text !== undefined ? { text: c.text } : {}) };
      if (existing) Object.assign(existing, value);
      else list.push({ id: c.id, position: c.position, ...value });
      return;
    }
    case "removeTempo": {
      const t = p.timeline.tempos.find((x) => x.id === c.eventId);
      if (!t) throw new CommandError(`Unknown tempo ${c.eventId}`);
      if (t.position.measureId === p.measures[0]!.id && isZero(t.position.offset))
        throw new CommandError("The initial tempo cannot be removed");
      p.timeline.tempos = p.timeline.tempos.filter((x) => x.id !== c.eventId);
      return;
    }

    case "setClef": {
      requireMeasure(p, c.position.measureId);
      const s = findStaff(p, c.staffId);
      const existing = s.clefs.find(
        (x) => x.position.measureId === c.position.measureId && cmp(x.position.offset, c.position.offset) === 0,
      );
      if (existing) existing.clef = c.clef;
      else s.clefs.push({ id: c.id, position: c.position, clef: c.clef });
      return;
    }
    case "removeClef": {
      for (const part of p.parts)
        for (const s of part.staves) {
          const cl = s.clefs.find((x) => x.id === c.eventId);
          if (!cl) continue;
          if (cl.position.measureId === p.measures[0]!.id && isZero(cl.position.offset))
            throw new CommandError("The initial clef cannot be removed");
          s.clefs = s.clefs.filter((x) => x.id !== c.eventId);
          return;
        }
      throw new CommandError(`Unknown clef ${c.eventId}`);
    }

    case "addPart": {
      const i = c.index ?? p.parts.length;
      if (i < 0 || i > p.parts.length) throw new CommandError("Part index out of range");
      p.parts.splice(i, 0, structuredClone(c.part) as Draft<Part>);
      return;
    }
    case "removePart": {
      const i = p.parts.findIndex((x) => x.id === c.partId);
      if (i < 0) throw new CommandError(`Unknown part ${c.partId}`);
      p.parts.splice(i, 1);
      return;
    }
    case "movePart": {
      const i = p.parts.findIndex((x) => x.id === c.partId);
      if (i < 0) throw new CommandError(`Unknown part ${c.partId}`);
      if (c.toIndex < 0 || c.toIndex >= p.parts.length) throw new CommandError("Part index out of range");
      const [moved] = p.parts.splice(i, 1);
      p.parts.splice(c.toIndex, 0, moved!);
      return;
    }
    case "setLayout": {
      const v = c.noteSpacing;
      if (v !== undefined && (!(v >= 0.7) || !(v <= 1.6))) throw new CommandError("noteSpacing out of range (0.7~1.6)");
      if (v === undefined || v === 1) {
        if (p.layout) delete p.layout.noteSpacing;
        if (p.layout && Object.keys(p.layout).length === 0) delete p.layout;
      } else (p.layout ??= {}).noteSpacing = v;
      return;
    }
    case "renamePart": {
      const part = p.parts.find((x) => x.id === c.partId);
      if (!part) throw new CommandError(`Unknown part ${c.partId}`);
      part.name = c.name;
      part.abbreviation = c.abbreviation;
      return;
    }
    case "addVoice": {
      const s = findStaff(p, c.staffId);
      if (s.voices.some((v) => v.number === c.voice.number)) throw new CommandError("Voice number already used");
      s.voices.push(structuredClone(c.voice) as Draft<Voice>);
      s.voices.sort((a, b) => a.number - b.number);
      return;
    }

    case "insertEvent": {
      requireMeasure(p, c.event.position.measureId);
      const v = findVoice(p, c.voiceId);
      const start = c.event.position.offset;
      const end = add(start, durationLength(c.event.duration));
      v.events = v.events.filter((e) => {
        if (e.position.measureId !== c.event.position.measureId) return true;
        const eEnd = add(e.position.offset, durationLength(e.duration));
        return !overlaps(start, end, e.position.offset, eEnd);
      });
      // 저장 순서는 의미가 없다. 시간 순서는 읽는 쪽(validate, 렌더러)이 마디·오프셋으로 정한다.
      v.events.push(structuredClone(c.event) as Draft<VoiceEvent>);
      return;
    }
    case "deleteEvent": {
      const { voice, index } = findEvent(p, c.eventId);
      if (c.remove) {
        voice.events.splice(index, 1);
        return;
      }
      const e = voice.events[index]!;
      voice.events[index] = {
        id: e.id,
        kind: "rest",
        position: e.position,
        duration: e.duration,
        ...(e.tupletGroupId ? { tupletGroupId: e.tupletGroupId } : {}),
      };
      return;
    }
    case "setDuration": {
      const { voice, index } = findEvent(p, c.eventId);
      voice.events[index]!.duration = c.duration;
      return;
    }
    case "addNoteToChord": {
      const { voice, index } = findEvent(p, c.eventId);
      const e = voice.events[index]!;
      if (e.kind === "rest") {
        voice.events[index] = {
          id: e.id,
          kind: "chord",
          position: e.position,
          duration: e.duration,
          notes: [structuredClone(c.note)],
          ...(e.tupletGroupId ? { tupletGroupId: e.tupletGroupId } : {}),
        };
      } else {
        e.notes.push(structuredClone(c.note));
      }
      return;
    }
    case "removeNoteFromChord": {
      const { voice, index } = findEvent(p, c.eventId);
      const e = voice.events[index]!;
      if (e.kind !== "chord") throw new CommandError("Event is not a chord");
      const remaining = e.notes.filter((n) => n.id !== c.noteId);
      if (remaining.length === e.notes.length) throw new CommandError(`Unknown note ${c.noteId}`);
      if (remaining.length === 0) {
        applyCommand(p, { type: "deleteEvent", eventId: e.id });
      } else e.notes = remaining;
      return;
    }
    case "updateNote": {
      Object.assign(findNote(p, c.noteId), c.patch);
      return;
    }
    case "transpose": {
      for (const id of c.eventIds) {
        const { voice, index } = findEvent(p, id);
        const e = voice.events[index]!;
        if (e.kind === "chord")
          for (const n of e.notes) {
            try {
              n.pitch = transposePitch(n.pitch, c.interval);
            } catch (err) {
              throw new CommandError((err as Error).message);
            }
          }
      }
      return;
    }
    case "setBeam": {
      const { voice, index } = findEvent(p, c.eventId);
      const e = voice.events[index]!;
      if (c.beam === "auto") delete e.beam;
      else e.beam = c.beam;
      return;
    }
    case "setEventMarks": {
      const { voice, index } = findEvent(p, c.eventId);
      const e = voice.events[index]!;
      if (e.kind !== "chord") throw new CommandError("Marks can only be set on chords");
      if (c.marks.length) e.marks = [...new Set(c.marks)];
      else delete e.marks;
      return;
    }
    case "addStaffMark": {
      const s = findStaff(p, c.staffId);
      for (const pos of markPositions(c.mark)) requireMeasure(p, pos.measureId);
      (s.marks ??= []).push(structuredClone(c.mark) as Draft<StaffMark>);
      return;
    }
    case "removeStaffMark":
    case "replaceStaffMark": {
      const id = c.type === "removeStaffMark" ? c.markId : c.mark.id;
      for (const part of p.parts)
        for (const s of part.staves) {
          const i = s.marks?.findIndex((m) => m.id === id) ?? -1;
          if (i < 0) continue;
          if (c.type === "removeStaffMark") {
            s.marks!.splice(i, 1);
            if (!s.marks!.length) delete s.marks;
          } else {
            for (const pos of markPositions(c.mark)) requireMeasure(p, pos.measureId);
            s.marks![i] = structuredClone(c.mark) as Draft<StaffMark>;
          }
          return;
        }
      throw new CommandError(`Unknown mark ${id}`);
    }
    case "setMeasureStructure": {
      const m = p.measures[requireMeasure(p, c.measureId)]!;
      for (const [k, v] of Object.entries(c.patch)) {
        const key = k as keyof MeasureStructure;
        if (v === undefined || v === false || (Array.isArray(v) && v.length === 0)) delete m[key];
        else (m as Record<string, unknown>)[key] = structuredClone(v);
      }
      return;
    }
    case "setVoiceHideRests": {
      const v = findVoice(p, c.voiceId);
      if (c.hide) v.hideRests = true;
      else delete v.hideRests;
      return;
    }
    default: {
      const never: never = c;
      throw new CommandError(`Unknown command ${(never as { type: string }).type}`);
    }
  }
}

/** 입력 보조: 새 이벤트가 마디를 넘는지 미리 확인할 때 사용한다. */
export function fitsInMeasure(offset: Fraction, duration: Duration, measureLength: Fraction): boolean {
  return !lt(offset, ZERO) && !gt(add(offset, durationLength(duration)), measureLength);
}
