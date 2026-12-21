import {
  buildPerformance,
  buildTimeline,
  type Fraction,
  mul,
  frac,
  type Project,
  toNumber,
} from "@composer-ai/score-model";

/**
 * Standard MIDI File (형식 1) 내보내기. 외부 라이브러리 없이 직접 작성한다.
 *  - 트랙 0: 템포·박자표·조표(실음) 메타 이벤트
 *  - 파트마다 트랙 1개: 이름, 프로그램 변경, 음표
 * MIDI는 연주 정보만 담는다. 음자리표·빔·임시표 철자·레이아웃은 보존되지 않는다 (기획서 6.2).
 */

export const PPQ = 960; // 4분음표당 틱. 셋잇단(320)·다섯잇단(192)·일곱잇단은 반올림될 수 있다.

function vlq(n: number): number[] {
  const bytes = [n & 0x7f];
  n >>>= 7;
  while (n > 0) {
    bytes.unshift((n & 0x7f) | 0x80);
    n >>>= 7;
  }
  return bytes;
}

const text = (s: string) => [...new TextEncoder().encode(s)];
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

interface TimedBytes {
  tick: number;
  order: number; // 같은 틱이면 note-off(0) → 메타/프로그램(1) → note-on(2)
  bytes: number[];
}

function track(events: TimedBytes[]): number[] {
  events.sort((a, b) => a.tick - b.tick || a.order - b.order);
  const data: number[] = [];
  let last = 0;
  for (const e of events) {
    data.push(...vlq(e.tick - last), ...e.bytes);
    last = e.tick;
  }
  data.push(0, 0xff, 0x2f, 0x00); // end of track
  return [...text("MTrk"), ...u32(data.length), ...data];
}

export function exportMidi(project: Project): Uint8Array {
  const tl = buildTimeline(project);
  const toTick = (f: Fraction) => Math.round(toNumber(mul(f, frac(4 * PPQ))));
  const conductor: TimedBytes[] = [];
  conductor.push({ tick: 0, order: 1, bytes: [0xff, 0x03, ...vlq(text(project.title).length), ...text(project.title)] });
  for (const t of project.timeline.tempos) {
    if (!tl.measureIndex.has(t.position.measureId)) continue;
    const quarterBpm = t.bpm * toNumber(t.beatUnit) * 4;
    const usPerQuarter = Math.round(60_000_000 / quarterBpm);
    conductor.push({ tick: toTick(tl.absolute(t.position)), order: 1, bytes: [0xff, 0x51, 0x03, (usPerQuarter >> 16) & 255, (usPerQuarter >> 8) & 255, usPerQuarter & 255] });
  }
  for (const ts of project.timeline.timeSignatures) {
    const i = tl.measureIndex.get(ts.measureId);
    if (i === undefined) continue;
    const dd = Math.log2(ts.denominator);
    if (!Number.isInteger(dd)) continue; // MIDI는 분모가 2의 거듭제곱인 박자만 표현한다
    conductor.push({ tick: toTick(tl.measureStarts[i]!), order: 1, bytes: [0xff, 0x58, 0x04, ts.numerator, dd, 24, 8] });
  }
  for (const k of project.timeline.keySignatures) {
    const i = tl.measureIndex.get(k.measureId);
    if (i === undefined) continue;
    conductor.push({ tick: toTick(tl.measureStarts[i]!), order: 1, bytes: [0xff, 0x59, 0x02, k.fifths & 0xff, k.mode === "minor" ? 1 : 0] });
  }

  const perf = buildPerformance(project, tl);
  const tracks = [track(conductor)];
  project.parts.forEach((part, pi) => {
    // 채널 10(인덱스 9)은 General MIDI 타악기 채널: 음높이 없는 타악기만 쓰고 다른 파트는 건너뛴다.
    const unpitched = !!part.instrument.unpitched;
    const ch = unpitched ? 9 : pi < 9 ? pi : pi + 1;
    if (ch > 15) return;
    const ev: TimedBytes[] = [{ tick: 0, order: 1, bytes: [0xff, 0x03, ...vlq(text(part.name).length), ...text(part.name)] }];
    if (!unpitched) ev.push({ tick: 0, order: 1, bytes: [0xc0 | ch, part.instrument.midiProgram & 0x7f] });
    for (const n of perf.filter((x) => x.partIndex === pi)) {
      const on = toTick(n.start);
      const off = toTick(n.end);
      if (off <= on || n.midi < 0 || n.midi > 127) continue;
      ev.push({ tick: on, order: 2, bytes: [0x90 | ch, n.midi, n.velocity] });
      ev.push({ tick: off, order: 0, bytes: [0x80 | ch, n.midi, 0] });
    }
    tracks.push(track(ev));
  });
  const header = [...text("MThd"), ...u32(6), 0, 1, (tracks.length >> 8) & 255, tracks.length & 255, (PPQ >> 8) & 255, PPQ & 255];
  return new Uint8Array([...header, ...tracks.flat()]);
}
