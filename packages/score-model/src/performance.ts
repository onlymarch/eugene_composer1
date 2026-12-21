import { durationLength } from "./duration.js";
import { add, cmp, type Fraction } from "./fraction.js";
import { toMidi, transposePitch } from "./pitch.js";
import { buildTimeline, type Timeline } from "./timeline.js";
import type { Id, Project, VoiceEvent } from "./types.js";

/**
 * 연주 이벤트: 악보를 소리로 바꾼 결과. 재생 엔진과 MIDI 내보내기가 같은 계산을 쓴다.
 *  - 음높이는 실음(이조 반영)이다.
 *  - 붙임줄로 이어진 음은 하나의 긴 음으로 합친다.
 *  - 셈여림·아티큘레이션 반영은 M3·M5 범위이며 지금은 고정 세기(velocity 80)를 쓴다.
 */
export interface PerformedNote {
  partIndex: number;
  midi: number;
  velocity: number;
  /** 절대 위치 (온음표 = 1). */
  start: Fraction;
  end: Fraction;
  /** 붙임줄로 합쳐진 모든 음표 ID (재생 중 강조 표시용). */
  noteIds: Id[];
}

export const DEFAULT_VELOCITY = 80;

export function buildPerformance(project: Project, tl: Timeline = buildTimeline(project)): PerformedNote[] {
  const out: PerformedNote[] = [];
  project.parts.forEach((part, partIndex) => {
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
              if (cont && cmp(cont.end, start) === 0) {
                cont.end = end;
                cont.noteIds.push(n.id);
                pn = cont;
              } else {
                pn = { partIndex, midi, velocity: DEFAULT_VELOCITY, start, end, noteIds: [n.id] };
                out.push(pn);
              }
              if (n.tieToNext) nextOpen.set(midi, pn);
            }
          }
          open = nextOpen;
        }
      }
  });
  return out.sort((a, b) => cmp(a.start, b.start) || a.midi - b.midi);
}
