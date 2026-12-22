import { durationLength } from "./duration.js";
import { clampVelocity, DEFAULT_VELOCITY, partDynamics, type VelocityPoint } from "./dynamics.js";
import { add, cmp, frac, type Fraction, mul, sub, toNumber } from "./fraction.js";
import type { EventMark } from "./marks.js";
import { neighbor, ornamentOf, ornamentPieces, type Span, sustain } from "./ornaments.js";
import { type Pitch, toMidi, transposePitch } from "./pitch.js";
import { buildTimeline, type Timeline } from "./timeline.js";
import type { Id, Part, Project, VoiceEvent } from "./types.js";

/**
 * 연주 이벤트: 악보를 소리로 바꾼 결과. 재생 엔진과 MIDI 내보내기가 같은 계산을 쓴다.
 *  - 음높이는 실음(이조 반영)이다.
 *  - 붙임줄로 이어진 음은 하나의 긴 음으로 합친다.
 *  - 셈여림·헤어핀은 세기로 바꾼다 (dynamics.ts).
 *  - 아티큘레이션: 스타카토는 길이 1/2, 스타카티시모 1/4, 테누토와 함께면 3/4. 악센트 +16, 마르카토 +24.
 *    붙임줄로 이어진 음은 세기는 첫 음의 기호를, 길이는 마지막 음의 기호를 따른다.
 *  - 장식음과 페달은 playback일 때만 푼다 (ornaments.ts). 화음에서는 맨 윗음만 꾸민다.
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

/** 적힌 위치가 들어 있는 마디 번호. */
function measureAtWritten(tl: Timeline, at: Fraction): number {
  let i = 0;
  while (i + 1 < tl.measureStarts.length - 1 && cmp(tl.measureStarts[i + 1]!, at) <= 0) i++;
  return i;
}

/** 곡선에서 at 위치의 세기 (사이는 직선). */
function velocityOn(curve: readonly VelocityPoint[], at: Fraction, start: number): number {
  let prev = { at: curve[0]!.at, velocity: start };
  for (const p of curve) {
    if (cmp(p.at, at) >= 0) {
      const span = toNumber(sub(p.at, prev.at));
      return span > 0 ? Math.round(prev.velocity + ((p.velocity - prev.velocity) * Math.max(0, toNumber(sub(at, prev.at)))) / span) : p.velocity;
    }
    prev = p;
  }
  return prev.velocity;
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

/** 파트의 페달 기호를 펼친 위치의 구간으로 바꾼다. 마디를 넘는 페달은 이어 붙인다. */
function pedalSpans(part: Part, tl: Timeline, played: readonly PlayedMeasure[]): Span[] {
  const spans: Span[] = [];
  for (const mark of part.staves.flatMap((s) => s.marks ?? [])) {
    if (mark.kind !== "pedal") continue;
    const from = tl.absolute(mark.start);
    const to = tl.absolute(mark.end);
    let open: (Span & { written: Fraction }) | null = null;
    for (const m of played) {
      const measureStart = tl.measureStarts[m.index]!;
      const measureEnd = add(measureStart, m.length);
      const a = cmp(from, measureStart) > 0 ? from : measureStart;
      const b = cmp(to, measureEnd) < 0 ? to : measureEnd;
      if (cmp(a, b) >= 0) continue;
      if (open && cmp(open.written, a) === 0 && cmp(open.end, add(a, m.shift)) === 0) {
        open.end = add(b, m.shift);
        open.written = b;
      } else {
        open = { start: add(a, m.shift), end: add(b, m.shift), written: b };
        spans.push(open);
      }
    }
  }
  return spans;
}

/**
 * order를 주지 않으면 적힌 순서다. 재생은 playOrder()의 순서를 쓴다.
 * playback이면 장식음과 페달까지 소리로 푼다 (MIDI 내보내기는 쓰지 않는다).
 */
export function buildPerformance(
  project: Project,
  tl: Timeline = buildTimeline(project),
  order: readonly number[] = writtenOrder(project),
  { playback = false }: { playback?: boolean } = {},
): PerformedNote[] {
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
      /** 장식음을 붙일 맨 윗음의 실음 높이. */
      top?: Pitch;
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
              const highest = Math.max(...e.notes.map((n) => toMidi(n.pitch)));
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
                  const top = !part.instrument.unpitched && toMidi(n.pitch) === highest ? transposePitch(n.pitch, part.instrument.transposition) : undefined;
                  info.set(pn, { first: e.marks ?? [], last: e.marks ?? [], lastLength: length, segments: [segment], top });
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
    if (!playback) return;
    const mine = out.filter((n) => n.partIndex === partIndex);
    for (const pn of mine) {
      const i = info.get(pn)!;
      const ornament = ornamentOf(i.first);
      if (!ornament || !i.top) continue;
      const first = i.segments[0]!;
      const fifths = tl.keySignatureAt(measureAtWritten(tl, first.start)).fifths;
      const seconds = tl.seconds(add(first.start, sub(pn.end, pn.start))) - tl.seconds(first.start);
      const pieces = ornamentPieces(ornament, pn.midi, neighbor(i.top, 1, fifths), neighbor(i.top, -1, fifths), pn.start, pn.end, seconds);
      const curve = pn.curve;
      const notes = pieces.map((piece, k) => ({
        partIndex,
        midi: piece.midi,
        // 잘게 나눈 음은 곡선 대신 시작할 때의 세기를 쓴다
        velocity: curve ? velocityOn(curve, piece.start, pn.velocity) : pn.velocity,
        start: piece.start,
        end: piece.end,
        writtenEnd: k === pieces.length - 1 ? pn.writtenEnd : piece.end,
        noteIds: pn.noteIds,
      }));
      out.splice(out.indexOf(pn), 1, ...notes);
    }
    sustain(out.filter((n) => n.partIndex === partIndex), pedalSpans(part, tl, played));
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
