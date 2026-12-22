import {
  add,
  buildPerformance,
  buildTimeline,
  cmp,
  fermataHolds,
  type Fraction,
  type Id,
  layOut,
  playOrder,
  type Project,
  sub,
} from "@composer-ai/score-model";

/** 초 단위로 바꾼 재생 일정. 재생 엔진과 테스트가 함께 쓴다 (DOM·오디오 비의존). */
export interface ScheduledNote {
  partIndex: number;
  instrumentId: string;
  midi: number;
  velocity: number;
  startSec: number;
  endSec: number;
  /** 악보에 적힌 길이의 끝 (화면 강조용). */
  writtenEndSec: number;
  /** 울리는 동안 세기가 변할 때의 곡선. */
  curve?: { sec: number; velocity: number }[];
  noteIds: Id[];
}

export interface Schedule {
  notes: ScheduledNote[];
  totalSec: number;
}

/**
 * from 위치(적힌 악보의 온음표 단위 절대 위치)부터 재생할 일정. 그 이전에 시작한 음은 제외한다.
 * 도돌이표·D.C. 등을 펼치고 페르마타에서 늘인다. from이 있는 마디는 처음 연주될 때부터 시작한다.
 */
export function buildSchedule(project: Project, from?: Fraction): Schedule {
  const tl = buildTimeline(project);
  const order = playOrder(project.measures);
  const played = layOut(tl, order);
  const holds = fermataHolds(project, tl, order);

  // 마디가 시작하는 초 (페르마타 제외)
  const startSec: number[] = [];
  let total = 0;
  for (const m of played) {
    const written = tl.measureStarts[m.index]!;
    startSec.push(total);
    total += tl.seconds(add(written, m.length)) - tl.seconds(written);
  }
  /** 펼친 위치 → 초. 페르마타가 그 위치까지 끝났으면 늘어난 시간을 더한다. */
  const seconds = (at: Fraction) => {
    let k = played.length - 1;
    while (k > 0 && cmp(played[k]!.start, at) > 0) k--;
    const m = played[k]!;
    const written = tl.measureStarts[m.index]!;
    const base = startSec[k]! + tl.seconds(add(written, sub(at, m.start))) - tl.seconds(written);
    return base + holds.filter((h) => cmp(h.at, at) <= 0).reduce((sum, h) => sum + h.seconds, 0);
  };

  let begin: Fraction | null = null;
  if (from) {
    const m = played.find((x) => cmp(tl.measureStarts[x.index]!, from) <= 0 && cmp(from, tl.measureStarts[x.index + 1]!) < 0);
    begin = m ? add(from, m.shift) : from;
  }
  const offset = begin ? seconds(begin) : 0;
  const notes = buildPerformance(project, tl, order)
    .filter((n) => !begin || cmp(n.start, begin) >= 0)
    .map((n) => ({
      partIndex: n.partIndex,
      instrumentId: project.parts[n.partIndex]!.instrument.id,
      midi: n.midi,
      velocity: n.velocity,
      startSec: seconds(n.start) - offset,
      endSec: seconds(n.end) - offset,
      writtenEndSec: seconds(n.writtenEnd) - offset,
      ...(n.curve && { curve: n.curve.map((c) => ({ sec: seconds(c.at) - offset, velocity: c.velocity })) }),
      noteIds: n.noteIds,
    }));
  const last = played.at(-1)!;
  return { notes, totalSec: seconds(add(last.start, last.length)) - offset };
}
