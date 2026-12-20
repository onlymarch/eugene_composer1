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
});
