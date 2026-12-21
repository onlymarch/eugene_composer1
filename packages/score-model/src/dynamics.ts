import { cmp, type Fraction } from "./fraction.js";
import type { DynamicValue } from "./marks.js";
import type { Timeline } from "./timeline.js";
import type { Part } from "./types.js";

/**
 * 셈여림·헤어핀을 재생 세기(MIDI velocity)로 바꾼다 (M5).
 *
 * 규칙
 *  - 셈여림 기호는 파트 전체(대보표의 두 오선 모두)에 적용하고, 다음 기호까지 이어진다. 처음 값은 mf.
 *  - sf·sfz·rfz는 그 위치에서 시작하는 음만 세게 내고 바탕 세기는 바꾸지 않는다. fp는 f로 치고 p로 이어진다.
 *  - 헤어핀은 시작 세기에서 끝 위치의 셈여림까지 고르게 변한다.
 *    끝 위치에 방향이 맞는 기호가 없으면 한 단계(15)만큼 변하고 그 세기가 이어진다.
 *  - 헤어핀 안에 다른 셈여림이 있으면 거기서 헤어핀이 끊긴다.
 */
export const DEFAULT_VELOCITY = 80;

const LEVEL: Partial<Record<DynamicValue, number>> = { ppp: 20, pp: 35, p: 50, mp: 65, mf: 80, f: 95, ff: 110, fff: 122 };
const HAIRPIN_STEP = 15;

export const clampVelocity = (v: number) => Math.max(1, Math.min(127, Math.round(v)));

/** 세기 곡선의 한 점. */
export interface VelocityPoint {
  at: Fraction;
  velocity: number;
}

type Item = { t: Fraction; level: number } | { t: Fraction; end: Fraction; from: number; to: number };

const num = (f: Fraction) => f.n / f.d;

function valueAt(item: Item | undefined, t: Fraction): number {
  if (!item) return DEFAULT_VELOCITY;
  if (!("end" in item)) return item.level;
  const length = num(item.end) - num(item.t);
  const x = length > 0 ? Math.max(0, Math.min(1, (num(t) - num(item.t)) / length)) : 1;
  return item.from + (item.to - item.from) * x;
}

export interface PartDynamics {
  /** 이 시각에 시작하는 음의 세기. */
  velocityAt(t: Fraction): number;
  /** 음이 울리는 동안 세기가 변하면 그 곡선 (시작·끝 포함). 변하지 않으면 undefined. */
  curve(start: Fraction, end: Fraction): VelocityPoint[] | undefined;
}

export function partDynamics(part: Part, tl: Timeline): PartDynamics {
  const marks = part.staves.flatMap((s) => s.marks ?? []);
  const steps: Item[] = [];
  const accents: { t: Fraction; velocity: number | null }[] = [];
  const hairpins: { t: Fraction; end: Fraction; up: boolean }[] = [];
  for (const m of marks) {
    if (m.kind === "dynamic" && tl.measureIndex.has(m.position.measureId)) {
      const t = tl.absolute(m.position);
      if (m.value === "fp") {
        accents.push({ t, velocity: LEVEL.f! });
        steps.push({ t, level: LEVEL.p! });
      } else if (LEVEL[m.value] !== undefined) steps.push({ t, level: LEVEL[m.value]! });
      else accents.push({ t, velocity: null }); // sf·sfz·rfz
    } else if (m.kind === "hairpin" && tl.measureIndex.has(m.start.measureId) && tl.measureIndex.has(m.end.measureId)) {
      hairpins.push({ t: tl.absolute(m.start), end: tl.absolute(m.end), up: m.type === "crescendo" });
    }
  }
  steps.sort((a, b) => cmp(a.t, b.t));
  hairpins.sort((a, b) => cmp(a.t, b.t));

  // 시간 순서로 쌓는다. 같은 시각이면 셈여림 다음에 헤어핀 (헤어핀은 그 셈여림에서 출발).
  const items: Item[] = [];
  const active = (t: Fraction) => items.filter((i) => cmp(i.t, t) <= 0).at(-1);
  let s = 0;
  for (const h of hairpins) {
    while (s < steps.length && cmp(steps[s]!.t, h.t) <= 0) items.push(steps[s++]!);
    const from = valueAt(active(h.t), h.t);
    const goal = steps.find((x) => cmp(x.t, h.end) === 0);
    const level = goal && "level" in goal ? goal.level : null;
    const to = level !== null && (h.up ? level > from : level < from) ? level : clampVelocity(from + (h.up ? HAIRPIN_STEP : -HAIRPIN_STEP));
    items.push({ t: h.t, end: h.end, from, to });
  }
  items.push(...steps.slice(s));
  items.sort((a, b) => cmp(a.t, b.t)); // 안정 정렬: 같은 시각의 순서는 그대로

  return {
    velocityAt(t) {
      const base = valueAt(active(t), t);
      const accent = accents.find((a) => cmp(a.t, t) === 0);
      return clampVelocity(accent ? accent.velocity ?? Math.max(base + 20, 100) : base);
    },
    curve(start, end) {
      const points: VelocityPoint[] = [];
      for (const [i, item] of items.entries()) {
        if (!("end" in item)) continue;
        const cut = items[i + 1]?.t;
        const stop = cut && cmp(cut, item.end) < 0 ? cut : item.end;
        const a = cmp(item.t, start) > 0 ? item.t : start;
        const b = cmp(stop, end) < 0 ? stop : end;
        if (cmp(a, b) >= 0) continue;
        points.push({ at: a, velocity: clampVelocity(valueAt(item, a)) }, { at: b, velocity: clampVelocity(valueAt(item, b)) });
      }
      return points.length ? points : undefined;
    },
  };
}
