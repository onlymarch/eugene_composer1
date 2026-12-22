import { describe, expect, it } from "vitest";
import { makeLoop } from "../src/index.js";

const RATE = 8000;
/** 서서히 작아지는 220 Hz + 배음. */
const tone = (seconds: number) =>
  Float32Array.from({ length: Math.round(seconds * RATE) }, (_, i) => {
    const t = i / RATE;
    return 0.5 * Math.exp(-t / 8) * (Math.sin(2 * Math.PI * 220 * t) + 0.3 * Math.sin(2 * Math.PI * 440.7 * t));
  });

/** 반복 재생했을 때의 신호. */
function play(data: Float32Array, loop: { start: number; end: number }, seconds: number) {
  const s = Math.round(loop.start * RATE);
  const e = Math.round(loop.end * RATE);
  return Float32Array.from({ length: seconds * RATE }, (_, i) => data[i < e ? i : s + ((i - s) % (e - s))]!);
}

describe("긴 음 반복 구간", () => {
  const data = tone(6);
  const loop = makeLoop([data], RATE, 0)!;

  it("감쇠 앞에서 끝나는 3초 넘는 구간", () => {
    expect(loop.end).toBeCloseTo(5.3, 2);
    expect(loop.end - loop.start).toBeGreaterThan(3);
  });

  it("20초를 반복해도 이음새에서 튀지 않고 크기가 고르다", () => {
    const out = play(data, loop, 20);
    let jump = 0;
    for (let i = RATE; i < out.length; i++) jump = Math.max(jump, Math.abs(out[i]! - out[i - 1]!));
    expect(jump).toBeLessThan(0.15); // 220 Hz 파형의 원래 최대 변화량 수준
    const levels: number[] = [];
    for (let at = 2 * RATE; at + RATE / 2 <= out.length; at += RATE / 2) {
      let sum = 0;
      for (let i = at; i < at + RATE / 2; i++) sum += out[i]! ** 2;
      levels.push(Math.sqrt(sum / (RATE / 2)));
    }
    const db = 20 * Math.log10(Math.max(...levels) / Math.min(...levels));
    expect(db).toBeLessThan(2); // 원본을 그대로 반복하면 4 dB 넘게 출렁인다
  });

  it("너무 짧은 녹음은 반복하지 않는다", () => expect(makeLoop([tone(1.5)], RATE, 0)).toBeNull());

  it("녹음에서 일찍 끝난 음은 소리가 있는 곳 안에서 반복한다", () => {
    const early = tone(6).map((x, i) => (i < 3 * RATE ? x : x * 0.02));
    expect(makeLoop([early], RATE, 0)!.end).toBeLessThan(3);
  });
});
