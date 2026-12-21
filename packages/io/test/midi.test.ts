import { Midi } from "@tonejs/midi";
import { describe, expect, it } from "vitest";
import {
  buildPerformance,
  buildTimeline,
  sequentialIds,
  toNumber,
} from "@composer-ai/score-model";
import { exportMidi, PPQ, TEST_SCORES } from "../src/index.js";

/** 독립 파서(@tonejs/midi)로 다시 읽어 음높이·시작·길이·템포를 비교한다 (기획서 6.3). */
describe("MIDI 내보내기", () => {
  for (const [name, make] of Object.entries(TEST_SCORES)) {
    it(`${name}: 파트별 트랙의 음높이·시작·길이가 연주 이벤트와 일치한다`, () => {
      const project = make(sequentialIds(name));
      const midi = new Midi(exportMidi(project));
      expect(midi.header.ppq).toBe(PPQ);
      expect(midi.tracks).toHaveLength(project.parts.length);
      const tl = buildTimeline(project);
      const perf = buildPerformance(project, tl);
      project.parts.forEach((_, pi) => {
        const expected = perf
          .filter((n) => n.partIndex === pi)
          .map((n) => [n.midi, Math.round(toNumber(n.start) * 4 * PPQ), Math.round(toNumber(n.end) * 4 * PPQ) - Math.round(toNumber(n.start) * 4 * PPQ)]);
        const got = midi.tracks[pi]!.notes.map((n) => [n.midi, n.ticks, n.durationTicks]);
        const sort = (xs: number[][]) => [...xs].sort((a, b) => a[1]! - b[1]! || a[0]! - b[0]!);
        expect(sort(got)).toEqual(sort(expected));
      });
    });
  }

  it("템포 변경: 6/8 Andante 점4분=60 → 4분음표 기준 90 BPM", () => {
    const midi = new Midi(exportMidi(TEST_SCORES.keyTime(sequentialIds("k"))));
    expect(midi.header.tempos.map((t) => Math.round(t.bpm))).toEqual([112, 90]);
    expect(midi.header.timeSignatures.map((t) => t.timeSignature)).toEqual([[4, 4], [3, 4], [6, 8]]);
  });

  it("이조: B♭ 클라리넷 기보 G4는 실음 F4(65)로 나간다", () => {
    const midi = new Midi(exportMidi(TEST_SCORES.chamber(sequentialIds("c"))));
    expect(midi.tracks[0]!.notes[0]!.midi).toBe(65);
    expect(midi.tracks[0]!.instrument.number).toBe(71);
  });

  it("붙임줄로 이어진 음은 하나의 긴 음이 된다 (E5 4분 + 8분 = 점4분)", () => {
    const midi = new Midi(exportMidi(TEST_SCORES.rhythms(sequentialIds("r"))));
    const e5 = midi.tracks[0]!.notes.filter((n) => n.midi === 76);
    expect(e5.map((n) => n.durationTicks)).toContain(PPQ * 1.5);
  });
});

describe("음높이 없는 타악기 MIDI", () => {
  it("타악기 파트는 채널 10(인덱스 9)에 GM 키로, 다른 파트는 채널 10을 쓰지 않는다", () => {
    const project = TEST_SCORES.percussion(sequentialIds("pc"));
    const midi = new Midi(exportMidi(project));
    project.parts.forEach((part, pi) => {
      const t = midi.tracks[pi]!;
      if (part.instrument.unpitched) {
        expect(t.channel).toBe(9);
        expect(new Set(t.notes.map((n) => n.midi))).toEqual(new Set([part.instrument.unpitched.midiKey]));
      } else expect(t.channel).not.toBe(9);
    });
  });
});
