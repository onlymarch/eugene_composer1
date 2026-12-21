import fs from "node:fs";
import { INSTRUMENTS, sequentialIds } from "@composer-ai/score-model";
import { TEST_SCORES } from "@composer-ai/io";
import { describe, expect, it } from "vitest";
import { buildSchedule, type Manifest, onsetSeconds, pickSample, sampleGain, sampleSetOf, UNPITCHED_SETS } from "../src/index.js";

const root = new URL("../../../apps/web/public/samples/", import.meta.url);
const manifest = JSON.parse(fs.readFileSync(new URL("manifest.json", root), "utf8")) as Manifest;

describe("배포 음원", () => {
  it("카탈로그의 모든 악기에 음원이 있고 manifest의 파일이 모두 있다", () => {
    for (const id of Object.keys(INSTRUMENTS)) expect(manifest.sets[sampleSetOf(id)]?.length, id).toBeGreaterThan(0);
    for (const s of Object.values(manifest.sets).flat()) expect(fs.statSync(new URL(s.f, root)).size, s.f).toBeGreaterThan(1000);
  });

  it("악기 음역 안에서는 음높이를 4반음 넘게 옮기지 않는다 (녹음이 비어 있는 곳은 따로 적는다)", () => {
    const worst: Record<string, number> = {};
    for (const [id, spec] of Object.entries(INSTRUMENTS)) {
      if (!spec.range || UNPITCHED_SETS.has(id)) continue;
      for (let midi = spec.range.lowest; midi <= spec.range.highest; midi++) {
        const shift = Math.abs(12 * Math.log2(pickSample(manifest, id, midi, 80)!.rate));
        worst[id] = Math.max(worst[id] ?? 0, Math.round(shift * 10) / 10);
      }
    }
    const wide = Object.fromEntries(Object.entries(worst).filter(([, v]) => v > 4));
    expect(wide).toMatchSnapshot();
  });

  it("가장 가까운 음과 velocity 층을 고른다", () => {
    const m: Manifest = { version: 1, sets: { piano: [{ m: 60, v: 70, f: "a" }, { m: 60, v: 127, f: "b" }, { m: 64, v: 127, f: "c" }], "snare-drum": [{ m: 38, v: 127, f: "s" }] } };
    expect(pickSample(m, "piano", 61, 40)).toEqual({ sample: m.sets.piano![0], rate: 2 ** (1 / 12) });
    expect(pickSample(m, "piano", 60, 80)!.sample.f).toBe("b");
    expect(pickSample(m, "piano", 63, 40)!.sample.f).toBe("c");
    expect(pickSample(m, "snare-drum", 64, 80)!.rate).toBe(1);
    expect(pickSample(m, "violin", 60, 80)).toBeNull();
  });

  it("재생 일정에 악기 ID가 들어간다", () => {
    const p = TEST_SCORES.percussion!(sequentialIds("s"));
    const ids = new Set(buildSchedule(p).notes.map((n) => n.instrumentId));
    expect([...ids].every((id) => id in INSTRUMENTS)).toBe(true);
    expect(ids.size).toBeGreaterThan(0);
  });

  it("녹음 크기가 달라도 세기가 클수록 크게 낸다", () => {
    // 여린 층(작게 녹음, 진폭 0.05)과 센 층(0.7)의 경계에서도 뒤집히지 않는다
    const out = (v: number) => sampleGain(v, v <= 70 ? 0.05 : 0.7) * (v <= 70 ? 0.05 : 0.7);
    const levels = [20, 35, 50, 65, 70, 71, 80, 95, 110, 122].map(out);
    expect(levels).toEqual([...levels].sort((a, b) => a - b));
  });

  it("앞의 빈 구간 길이를 찾는다", () => {
    const x = new Float32Array(2000);
    x.fill(0.5, 1040);
    expect(onsetSeconds(x, 1000)).toBe(1);
  });
});
