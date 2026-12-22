import {
  add,
  buildPerformance,
  buildTimeline,
  cmp,
  fermataHolds,
  frac,
  type Fraction,
  type Id,
  layOut,
  playOrder,
  type Project,
  sub,
  toNumber,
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

/** 메트로놈 박. accent는 마디 첫 박. */
export interface Beat {
  sec: number;
  accent: boolean;
}

/** 재생 순서의 한 마디. */
export interface ScheduledMeasure {
  /** 적힌 마디 번호 (0부터). */
  index: number;
  sec: number;
  beatSec: number;
  beatsPerBar: number;
  /** 못갖춘마디에서 모자라는 시간. */
  missingSec: number;
}

export interface Schedule {
  notes: ScheduledNote[];
  totalSec: number;
  beats: Beat[];
  measures: ScheduledMeasure[];
}

/** 카운트인: 시작 위치의 박으로 한 마디. 곡 처음이 못갖춘마디면 모자란 박을 더 센다. sec는 0부터. */
export function countIn(schedule: Schedule, position: number): { beats: Beat[]; totalSec: number } {
  const m = measureAt(schedule, position);
  if (!m) return { beats: [], totalSec: 0 };
  const extra = position < 1e-6 ? Math.round(m.missingSec / m.beatSec) : 0;
  const n = m.beatsPerBar + extra;
  const beats = Array.from({ length: n }, (_, i) => ({ sec: i * m.beatSec, accent: i % m.beatsPerBar === 0 }));
  return { beats, totalSec: n * m.beatSec };
}

/** 그 시각에 연주 중인 마디. */
export function measureAt(schedule: Schedule, sec: number): ScheduledMeasure | undefined {
  let found = schedule.measures[0];
  for (const m of schedule.measures) if (m.sec <= sec + 1e-6) found = m;
  return found;
}

export interface ScheduleOptions {
  /** 이 마디들(0부터, 양끝 포함)만 적힌 순서로 연주한다 (구간 반복). */
  range?: { from: number; to: number };
}

/**
 * 곡 전체의 재생 일정. 도돌이표·D.C. 등을 펼치고 페르마타에서 늘인다.
 * range를 주면 그 마디들만 적힌 순서로 연주한다.
 */
export function buildSchedule(project: Project, options: ScheduleOptions = {}): Schedule {
  const tl = buildTimeline(project);
  const { range } = options;
  const order = range
    ? project.measures.map((_, i) => i).filter((i) => i >= range.from && i <= range.to)
    : playOrder(project.measures);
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

  const beats: Beat[] = [];
  const measures: ScheduledMeasure[] = played.map((m, k) => {
    const ts = tl.timeSignatureAt(m.index);
    // 6/8·9/8·12/8은 점4분음표, 그 밖에는 분모가 한 박
    const compound = ts.denominator === 8 && ts.numerator % 3 === 0 && ts.numerator > 3;
    const beat = compound ? frac(3, 8) : frac(1, ts.denominator);
    const nominal = frac(ts.numerator, ts.denominator);
    // 첫 못갖춘마디는 끝을 맞춰 센다
    const missing = m.index === 0 && cmp(m.length, nominal) < 0 ? sub(nominal, m.length) : frac(0);
    for (let at = sub(frac(0), missing), i = 0; cmp(at, m.length) < 0; at = add(at, beat), i++)
      if (cmp(at, frac(0)) >= 0) beats.push({ sec: seconds(add(m.start, at)), accent: i === 0 });
    const written = tl.measureStarts[m.index]!;
    const beatSec = tl.seconds(add(written, beat)) - tl.seconds(written);
    return {
      index: m.index,
      // 앞 마디 끝의 페르마타 뒤에서 시작한다
      sec: k === 0 ? 0 : seconds(m.start),
      beatSec,
      beatsPerBar: compound ? ts.numerator / 3 : ts.numerator,
      missingSec: (beatSec * toNumber(missing)) / toNumber(beat),
    };
  });

  const notes = buildPerformance(project, tl, order, { playback: true }).map((n) => ({
    partIndex: n.partIndex,
    instrumentId: project.parts[n.partIndex]!.instrument.id,
    midi: n.midi,
    velocity: n.velocity,
    startSec: seconds(n.start),
    endSec: seconds(n.end),
    writtenEndSec: seconds(n.writtenEnd),
    ...(n.curve && { curve: n.curve.map((c) => ({ sec: seconds(c.at), velocity: c.velocity })) }),
    noteIds: n.noteIds,
  }));
  const last = played.at(-1);
  return { notes, totalSec: last ? seconds(add(last.start, last.length)) : 0, beats, measures };
}

/** 적힌 위치(온음표 단위)가 처음 연주되는 시각. 일정에 없는 위치면 0. */
export function secondsOf(project: Project, schedule: Schedule, at: Fraction): number {
  const tl = buildTimeline(project);
  const m = schedule.measures.find((x) => cmp(tl.measureStarts[x.index]!, at) <= 0 && cmp(at, tl.measureStarts[x.index + 1]!) < 0);
  if (!m) return 0;
  // 같은 마디 안에서는 템포가 바뀌어도 적힌 시간 차이를 그대로 더한다
  return m.sec + tl.seconds(at) - tl.seconds(tl.measureStarts[m.index]!);
}
