import { describe, expect, it } from "vitest";
import { sequentialIds } from "@composer-ai/score-model";
import { TEST_SCORES } from "@composer-ai/io";
import { buildSchedule } from "../src/index.js";

describe("재생 일정 (기획서 8.3: 악보와 실제 소리 일치)", () => {
  it("♩=96 피아노 8마디: 2마디 첫 음은 2.5초, 곡 길이는 20초", () => {
    const s = buildSchedule(TEST_SCORES.piano8(sequentialIds("p")));
    const bar2 = s.notes.filter((n) => Math.abs(n.startSec - 2.5) < 1e-9);
    expect(bar2.map((n) => n.midi).sort()).toEqual([48, 81]); // 왼손 C3, 오른손 A5
    expect(s.totalSec).toBeCloseTo(20);
  });

  it("템포 변경 이후 시간은 새 템포로 계산된다 (6/8 점4분=60 → 8분음표 1/3초)", () => {
    const s = buildSchedule(TEST_SCORES.keyTime(sequentialIds("k")));
    // 4/4 ×2 (♩=112) + 3/4 ×2 = 14박 × 60/112 = 7.5초
    const m5 = s.notes.filter((n) => Math.abs(n.startSec - 7.5) < 1e-9);
    expect(m5.length).toBeGreaterThan(0);
    const next = s.notes.filter((n) => Math.abs(n.startSec - (7.5 + 1 / 3)) < 1e-9);
    expect(next.length).toBe(2);
  });

  it("도돌이표를 펼치고, 선택한 마디부터는 처음 연주되는 자리에서 시작한다", () => {
    const p = structuredClone(TEST_SCORES.piano8(sequentialIds("r"))); // ♩=96, 4/4: 한 마디 2.5초
    p.measures[1]!.repeatEnd = true;
    const all = buildSchedule(p);
    expect(all.totalSec).toBeCloseTo(25); // 1 2 1 2 3 … 8
    const from = buildSchedule(p, { n: 2, d: 1 }); // 3마디부터
    expect(from.totalSec).toBeCloseTo(15);
    expect(Math.min(...from.notes.map((n) => n.startSec))).toBeCloseTo(0);
  });

  it("페르마타: 음이 두 배가 되고 그 뒤의 모든 파트가 밀린다", () => {
    const p = structuredClone(TEST_SCORES.piano8(sequentialIds("f")));
    const plain = buildSchedule(p);
    const events = p.parts[0]!.staves[0]!.voices[0]!.events;
    const first = events.find((e) => e.kind === "chord")!;
    if (first.kind !== "chord") throw new Error();
    first.marks = ["fermata"];
    const held = buildSchedule(p);
    const id = first.notes[0]!.id;
    const length = plain.notes.find((n) => n.noteIds.includes(id))!.endSec;
    expect(held.notes.find((n) => n.noteIds.includes(id))!.endSec).toBeCloseTo(length * 2);
    expect(held.totalSec).toBeCloseTo(plain.totalSec + length);
    const later = (s: typeof plain) => s.notes.filter((n) => n.startSec >= length - 1e-9);
    expect(later(held).length).toBeGreaterThan(0);
    expect(held.notes.at(-1)!.startSec).toBeCloseTo(plain.notes.at(-1)!.startSec + length);
  });
});
