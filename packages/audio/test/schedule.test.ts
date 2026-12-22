import { describe, expect, it } from "vitest";
import { sequentialIds } from "@composer-ai/score-model";
import { TEST_SCORES } from "@composer-ai/io";
import { buildSchedule, countIn, secondsOf } from "../src/index.js";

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

  it("도돌이표를 펼치고, 위치는 처음 연주되는 시각이 된다", () => {
    const p = structuredClone(TEST_SCORES.piano8(sequentialIds("r"))); // ♩=96, 4/4: 한 마디 2.5초
    p.measures[1]!.repeatEnd = true;
    const all = buildSchedule(p);
    expect(all.totalSec).toBeCloseTo(25); // 1 2 1 2 3 … 8
    expect(secondsOf(p, all, { n: 2, d: 1 })).toBeCloseTo(10); // 3마디는 도돌이 뒤에 처음 나온다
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

  it("메트로놈 박: 마디 첫 박 강세, 6/8은 점4분음표", () => {
    const s = buildSchedule(TEST_SCORES.keyTime(sequentialIds("b")));
    expect(s.measures[0]).toMatchObject({ beatsPerBar: 4, sec: 0 });
    expect(s.beats.slice(0, 5).map((b) => b.accent)).toEqual([true, false, false, false, true]);
    const six = s.measures.find((m) => m.beatsPerBar === 2)!;
    expect(s.beats.filter((b) => b.sec >= six.sec - 1e-9 && b.sec < six.sec + six.beatSec * 2 - 1e-9)).toHaveLength(2);
  });

  it("구간 반복 일정은 고른 마디만 0초부터 적힌 순서로 낸다", () => {
    const p = structuredClone(TEST_SCORES.piano8(sequentialIds("l")));
    p.measures[2]!.repeatEnd = true;
    const s = buildSchedule(p, { range: { from: 1, to: 2 } });
    expect(s.totalSec).toBeCloseTo(5);
    expect(s.measures.map((m) => m.index)).toEqual([1, 2]);
    expect(Math.min(...s.notes.map((n) => n.startSec))).toBeCloseTo(0);
    expect(s.beats).toHaveLength(8);
  });

  it("카운트인: 한 마디, 못갖춘마디로 시작하면 모자란 박을 더 센다", () => {
    const p = structuredClone(TEST_SCORES.piano8(sequentialIds("c")));
    expect(countIn(buildSchedule(p), 0).totalSec).toBeCloseTo(2.5);
    p.measures[0]!.actualLength = { n: 1, d: 4 };
    const s = buildSchedule(p, { range: { from: 0, to: 0 } });
    expect(s.beats).toEqual([{ sec: 0, accent: false }]); // 4번째 박
    expect(countIn(s, 0).beats).toHaveLength(7);
  });
});
