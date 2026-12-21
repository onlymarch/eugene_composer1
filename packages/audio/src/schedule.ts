import {
  buildPerformance,
  buildTimeline,
  cmp,
  type Fraction,
  type Id,
  type Project,
} from "@composer-ai/score-model";

/** 초 단위로 바꾼 재생 일정. 재생 엔진과 테스트가 함께 쓴다 (DOM·오디오 비의존). */
export interface ScheduledNote {
  partIndex: number;
  instrumentId: string;
  midi: number;
  velocity: number;
  startSec: number;
  endSec: number;
  noteIds: Id[];
}

export interface Schedule {
  notes: ScheduledNote[];
  totalSec: number;
}

/** from 위치(온음표 단위 절대 위치)부터 재생할 일정. 그 이전에 시작한 음은 제외한다. */
export function buildSchedule(project: Project, from?: Fraction): Schedule {
  const tl = buildTimeline(project);
  const offset = from ? tl.seconds(from) : 0;
  const notes = buildPerformance(project, tl)
    .filter((n) => !from || cmp(n.start, from) >= 0)
    .map((n) => ({
      partIndex: n.partIndex,
      instrumentId: project.parts[n.partIndex]!.instrument.id,
      midi: n.midi,
      velocity: n.velocity,
      startSec: tl.seconds(n.start) - offset,
      endSec: tl.seconds(n.end) - offset,
      noteIds: n.noteIds,
    }));
  return { notes, totalSec: tl.seconds(tl.measureStarts.at(-1)!) - offset };
}
