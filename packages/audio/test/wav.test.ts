import { describe, expect, it } from "vitest";
import { encodeWav } from "../src/index.js";

describe("WAV", () => {
  it("머리말과 샘플 값 (16비트 스테레오, 범위를 넘으면 자름)", () => {
    const wav = encodeWav([Float32Array.of(0, 1, -2), Float32Array.of(0.5, 0, 0)], 44100);
    const v = new DataView(wav.buffer);
    expect(String.fromCharCode(...wav.slice(0, 4), ...wav.slice(8, 12))).toBe("RIFFWAVE");
    expect([wav.length, v.getUint32(4, true), v.getUint16(22, true), v.getUint32(24, true), v.getUint32(40, true)]).toEqual([56, 48, 2, 44100, 12]);
    expect([0, 1, 2, 3, 4, 5].map((i) => v.getInt16(44 + i * 2, true))).toEqual([0, 16384, 32767, 0, -32767, 0]);
  });
});
