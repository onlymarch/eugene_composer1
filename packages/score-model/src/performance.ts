import { durationLength } from "./duration.js";
import { clampVelocity, DEFAULT_VELOCITY, partDynamics, type VelocityPoint } from "./dynamics.js";
import { add, cmp, frac, type Fraction, mul, sub } from "./fraction.js";
import type { EventMark } from "./marks.js";
import { toMidi, transposePitch } from "./pitch.js";
import { buildTimeline, type Timeline } from "./timeline.js";
import type { Id, Project, VoiceEvent } from "./types.js";

/**
 * 연주 이벤트: 악보를 소리로 바꾼 결과. 재생 엔진과 MIDI 내보내기가 같은 계산을 쓴다.
 *  - 음높이는 실음(이조 반영)이다.
 *  - 붙임줄로 이어진 음은 하나의 긴 음으로 합친다.
 *  - 셈여림·헤어핀은 세기로 바꾼다 (dynamics.ts).
 *  - 아티큘레이션: 스타카토는 길이 1/2, 스타카티시모 1/4, 테누토와 함께면 3/4. 악센트 +16, 마르카토 +24.
 *    붙임줄로 이어진 음은 세기는 첫 음의 기호를, 길이는 마지막 음의 기호를 따른다.
 */
export interface PerformedNote {
  partIndex: number;
  midi: number;
  velocity: number;
  /** 절대 위치 (온음표 = 1). */
  start: Fraction;
  /** 소리가 끝나는 위치 (스타카토는 악보 길이보다 짧다). */
  end: Fraction;
  /** 악보에 적힌 길이의 끝 (화면 강조용). */
  writtenEnd: Fraction;
  /** 울리는 동안 세기가 변할 때의 곡선 (헤어핀). */
  curve?: VelocityPoint[];
  /** 붙임줄로 합쳐진 모든 음표 ID (재생 중 강조 표시용). */
  noteIds: Id[];
}

/** 악보 길이에서 실제로 소리 내는 비율. */
function lengthRatio(marks: readonly EventMark[]): Fraction | null {
  if (marks.includes("staccatissimo")) return frac(1, 4);
  if (marks.includes("staccato")) return marks.includes("tenuto") ? frac(3, 4) : frac(1, 2);
  return null;
}
const accentOf = (marks: readonly EventMark[]) => (marks.includes("marcato") ? 24 : marks.includes("accent") ? 16 : 0);

/** 재생 순서의 한 마디. start는 펼친 악보에서의 위치, shift는 (펼친 위치 − 적힌 위치). */
export interface PlayedMeasure {
  index: number;
  start: Fraction;
  length: Fraction;
  shift: Fraction;
}

/** 마디 번호 순서를 펼친 위치로 바꾼다. */
export function layOut(tl: Timeline, order: readonly number[]): PlayedMeasure[] {
  let at = frac(0);
  return order.map((index) => {
    const written = tl.measureStarts[index]!;
    const length = sub(tl.measureStarts[index + 1]!, written);
    const m = { index, start: at, length, shift: sub(at, written) };
    at = add(at, length);
    return m;
  });
}

const writtenOrder = (project: Project) => project.measures.map((_, i) => i);

/** 마디 번호별 이벤트 (위치 순). */
function byMeasure(events: readonly VoiceEvent[], tl: Timeline): Map<number, VoiceEvent[]> {
  const out = new Map<number, VoiceEvent[]>();
  for (const e of events) {
    const i = tl.measureIndex.get(e.position.measureId);
    if (i !== undefined) out.set(i, [...(out.get(i) ?? []), e]);
  }
  for (const list of out.values()) list.sort((a, b) => cmp(a.position.offset, b.position.offset));
  return out;
}

/** order를 주지 않으면 적힌 순서다. 재생은 playOrder()의 순서를 쓴다. */
export function buildPerformance(project: Project, tl: Timeline = buildTimeline(project), order: readonly number[] = writtenOrder(project)): PerformedNote[] {
  const out: PerformedNote[] = [];
  const played = layOut(tl, order);
  project.parts.forEach((part, partIndex) => {
    const dynamics = partDynamics(part, tl);
    /** 음마다: 첫 음의 기호(세기), 마지막 음의 기호와 길이(끝 자르기), 적힌 위치의 조각들(헤어핀). */
    interface Info {
      first: readonly EventMark[];
      last: readonly EventMark[];
      lastLength: Fraction;
      segments: { start: Fraction; end: Fraction; shift: Fraction }[];
    }
    const info = new Map<PerformedNote, Info>();
    for (const staff of part.staves)
      for (const voice of staff.voices) {
        const events = byMeasure(voice.events, tl);
        // 붙임줄 진행 중인 음: midi → PerformedNote
        let open = new Map<number, PerformedNote>();
        let previous = -1;
        for (const m of played) {
          // 되돌아가거나 건너뛰면 붙임줄을 끊는다. 번호 괄호만 건너뛴 경우는 이어 둔다.
          const follows = m.index > previous && project.measures.slice(previous + 1, m.index).every((x) => x.ending);
          if (!follows) open = new Map();
          previous = m.index;
          for (const e of events.get(m.index) ?? []) {
            const written = tl.absolute(e.position);
            const length = durationLength(e.duration);
            const start = add(written, m.shift);
            const end = add(start, length);
            const segment = { start: written, end: add(written, length), shift: m.shift };
            const nextOpen = new Map<number, PerformedNote>();
            if (e.kind === "chord") {
              for (const n of e.notes) {
                const midi = part.instrument.unpitched
                  ? part.instrument.unpitched.midiKey
                  : toMidi(transposePitch(n.pitch, part.instrument.transposition));
                const cont = open.get(midi);
                let pn: PerformedNote;
                if (cont && cmp(cont.writtenEnd, start) === 0) {
                  cont.end = cont.writtenEnd = end;
                  cont.noteIds.push(n.id);
                  pn = cont;
                  const i = info.get(pn)!;
                  i.last = e.marks ?? [];
                  i.lastLength = length;
                  i.segments.push(segment);
                } else {
                  pn = { partIndex, midi, velocity: DEFAULT_VELOCITY, start, end, writtenEnd: end, noteIds: [n.id] };
                  out.push(pn);
                  info.set(pn, { first: e.marks ?? [], last: e.marks ?? [], lastLength: length, segments: [segment] });
                }
                if (n.tieToNext) nextOpen.set(midi, pn);
              }
            }
            open = nextOpen;
          }
        }
      }
    for (const [pn, i] of info) {
      const accent = accentOf(i.first);
      pn.velocity = clampVelocity(dynamics.velocityAt(i.segments[0]!.start) + accent);
      const curve = i.segments.flatMap((s) =>
        (dynamics.curve(s.start, s.end) ?? []).map((p) => ({ at: add(p.at, s.shift), velocity: clampVelocity(p.velocity + accent) })),
      );
      if (curve.length) pn.curve = curve;
      const ratio = lengthRatio(i.last);
      if (ratio) pn.end = sub(pn.writtenEnd, mul(i.lastLength, sub(frac(1), ratio)));
    }
  });
  return out.sort((a, b) => cmp(a.start, b.start) || a.midi - b.midi);
}

/** 페르마타: 그 음의 끝에서 모든 파트가 음 길이만큼 더 기다린다 (음이 두 배 길어진다). */
export interface Hold {
  /** 펼친 악보에서 페르마타 음이 끝나는 위치. */
  at: Fraction;
  seconds: number;
}

export function fermataHolds(project: Project, tl: Timeline = buildTimeline(project), order: readonly number[] = writtenOrder(project)): Hold[] {
  const holds: Hold[] = [];
  const voices = project.parts.flatMap((p) => p.staves.flatMap((s) => s.voices.map((v) => byMeasure(v.events, tl))));
  for (const m of layOut(tl, order))
    for (const events of voices)
      for (const e of events.get(m.index) ?? []) {
        if (e.kind !== "chord" || !e.marks?.includes("fermata")) continue;
        const start = tl.absolute(e.position);
        const end = add(start, durationLength(e.duration));
        const at = add(end, m.shift);
        const seconds = tl.seconds(end) - tl.seconds(start);
        const same = holds.find((h) => cmp(h.at, at) === 0);
        if (same) same.seconds = Math.max(same.seconds, seconds);
        else holds.push({ at, seconds });
      }
  return holds.sort((a, b) => cmp(a.at, b.at));
}
