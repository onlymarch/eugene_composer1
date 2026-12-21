import { durationLength } from "./duration.js";
import {
  type Fraction,
  add,
  cmp,
  frac,
  sub,
  toNumber,
  ZERO,
} from "./fraction.js";
import { intervalFifths } from "./pitch.js";
import type {
  ClefEvent,
  Id,
  KeySignatureEvent,
  Part,
  Position,
  Project,
  Staff,
  TempoEvent,
  TimeSignatureEvent,
  VoiceEvent,
} from "./types.js";

/**
 * 프로젝트의 마디 상대 위치를 절대 위치·재생 시간으로 바꾸는 계산 결과.
 * 저장하지 않고 필요할 때 만든다 (편집 후 다시 생성).
 */
export interface Timeline {
  measureIndex: ReadonlyMap<Id, number>;
  /** i번째 마디의 시작 위치 (온음표 = 1). 길이 = 마디 수 + 1 (마지막 값 = 곡 전체 길이). */
  measureStarts: readonly Fraction[];
  measureLengths: readonly Fraction[];
  timeSignatureAt(index: number): TimeSignatureEvent;
  keySignatureAt(index: number): KeySignatureEvent;
  absolute(pos: Position): Fraction;
  /** 절대 위치(온음표 단위) → 초. 템포 변경을 적분한다. */
  seconds(abs: Fraction): number;
}

export class TimelineError extends Error {}

function latestAtOrBefore<T extends { measureId: Id }>(
  events: readonly T[],
  index: number,
  measureIndex: ReadonlyMap<Id, number>,
): T | undefined {
  let best: T | undefined;
  let bestIdx = -1;
  for (const e of events) {
    const i = measureIndex.get(e.measureId);
    if (i !== undefined && i <= index && i > bestIdx) {
      best = e;
      bestIdx = i;
    }
  }
  return best;
}

export function buildTimeline(project: Project): Timeline {
  const measureIndex = new Map<Id, number>();
  project.measures.forEach((m, i) => measureIndex.set(m.id, i));

  const { timeSignatures, keySignatures, tempos } = project.timeline;

  const timeSignatureAt = (i: number) => {
    const t = latestAtOrBefore(timeSignatures, i, measureIndex);
    if (!t) throw new TimelineError("No time signature at the first measure");
    return t;
  };
  const keySignatureAt = (i: number) => {
    const k = latestAtOrBefore(keySignatures, i, measureIndex);
    if (!k) throw new TimelineError("No key signature at the first measure");
    return k;
  };

  const measureLengths: Fraction[] = [];
  const measureStarts: Fraction[] = [ZERO];
  project.measures.forEach((m, i) => {
    const ts = timeSignatureAt(i);
    const len = m.actualLength ?? frac(ts.numerator, ts.denominator);
    measureLengths.push(len);
    measureStarts.push(add(measureStarts[i]!, len));
  });

  const absolute = (pos: Position): Fraction => {
    const i = measureIndex.get(pos.measureId);
    if (i === undefined) throw new TimelineError(`Unknown measure ${pos.measureId}`);
    return add(measureStarts[i]!, pos.offset);
  };

  // 템포 맵: 절대 위치 순으로 정렬하고, 각 구간 시작의 누적 초를 미리 계산한다.
  const tempoMap = tempos
    .filter((t) => measureIndex.has(t.position.measureId))
    .map((t) => ({ at: absolute(t.position), t }))
    .sort((a, b) => cmp(a.at, b.at));
  if (tempoMap.length === 0 || cmp(tempoMap[0]!.at, ZERO) !== 0) {
    throw new TimelineError("No tempo at the start of the piece");
  }
  const secPerWhole = (t: TempoEvent) => 60 / (t.bpm * toNumber(t.beatUnit));
  const segStartSec: number[] = [0];
  for (let k = 1; k < tempoMap.length; k++) {
    const prev = tempoMap[k - 1]!;
    const span = toNumber(sub(tempoMap[k]!.at, prev.at));
    segStartSec.push(segStartSec[k - 1]! + span * secPerWhole(prev.t));
  }
  const seconds = (abs: Fraction): number => {
    let k = 0;
    while (k + 1 < tempoMap.length && cmp(tempoMap[k + 1]!.at, abs) <= 0) k++;
    const seg = tempoMap[k]!;
    return segStartSec[k]! + toNumber(sub(abs, seg.at)) * secPerWhole(seg.t);
  };

  return {
    measureIndex,
    measureStarts,
    measureLengths,
    timeSignatureAt,
    keySignatureAt,
    absolute,
    seconds,
  };
}

/** 이벤트의 끝 위치 (마디 안 오프셋). */
export function eventEnd(e: VoiceEvent): Fraction {
  return add(e.position.offset, durationLength(e.duration));
}

/** 해당 위치에 적용되는 음자리표. 같은 위치의 변경은 그 위치부터 적용된다. */
export function clefAt(staff: Staff, pos: Position, tl: Timeline): ClefEvent {
  const target = tl.absolute(pos);
  let best: ClefEvent | undefined;
  let bestAt: Fraction | undefined;
  for (const c of staff.clefs) {
    if (!tl.measureIndex.has(c.position.measureId)) continue;
    const at = tl.absolute(c.position);
    if (cmp(at, target) <= 0 && (!bestAt || cmp(at, bestAt) >= 0)) {
      best = c;
      bestAt = at;
    }
  }
  if (!best) throw new TimelineError(`Staff ${staff.id} has no clef at the start`);
  return best;
}

/**
 * 파트의 기보 조표. 조표는 실음 기준으로 저장하므로 이조 악기는 이동시킨다.
 * B♭ 클라리넷: 실음 C장조(0) → 기보 D장조(+2).
 */
export function writtenKeyFifths(concertFifths: number, part: Part): number {
  if (part.instrument.unpitched) return 0; // 음높이 없는 타악기 오선에는 조표가 없다
  return concertFifths - intervalFifths(part.instrument.transposition);
}
