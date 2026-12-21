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

export function buildPerformance(project: Project, tl: Timeline = buildTimeline(project)): PerformedNote[] {
  const out: PerformedNote[] = [];
  project.parts.forEach((part, partIndex) => {
    const dynamics = partDynamics(part, tl);
    /** 음마다: 첫 음의 기호(세기), 마지막 음의 기호와 길이(끝 자르기). */
    const marksOf = new Map<PerformedNote, { first: readonly EventMark[]; last: readonly EventMark[]; lastLength: Fraction }>();
    for (const staff of part.staves)
      for (const voice of staff.voices) {
        const events = [...voice.events]
          .filter((e) => tl.measureIndex.has(e.position.measureId))
          .sort((a, b) => cmp(tl.absolute(a.position), tl.absolute(b.position)));
        // 붙임줄 진행 중인 음: midi → PerformedNote
        let open = new Map<number, PerformedNote>();
        for (const e of events as VoiceEvent[]) {
          const start = tl.absolute(e.position);
          const end = add(start, durationLength(e.duration));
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
                Object.assign(marksOf.get(pn)!, { last: e.marks ?? [], lastLength: durationLength(e.duration) });
              } else {
                pn = { partIndex, midi, velocity: DEFAULT_VELOCITY, start, end, writtenEnd: end, noteIds: [n.id] };
                out.push(pn);
                marksOf.set(pn, { first: e.marks ?? [], last: e.marks ?? [], lastLength: durationLength(e.duration) });
              }
              if (n.tieToNext) nextOpen.set(midi, pn);
            }
          }
          open = nextOpen;
        }
      }
    for (const [pn, m] of marksOf) {
      const accent = accentOf(m.first);
      pn.velocity = clampVelocity(dynamics.velocityAt(pn.start) + accent);
      const curve = dynamics.curve(pn.start, pn.writtenEnd);
      if (curve) pn.curve = curve.map((p) => ({ at: p.at, velocity: clampVelocity(p.velocity + accent) }));
      const ratio = lengthRatio(m.last);
      if (ratio) pn.end = sub(pn.writtenEnd, mul(m.lastLength, sub(frac(1), ratio)));
    }
  });
  return out.sort((a, b) => cmp(a.start, b.start) || a.midi - b.midi);
}
