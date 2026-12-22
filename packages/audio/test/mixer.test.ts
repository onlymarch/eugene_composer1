import { describe, expect, it } from "vitest";
import { partGains } from "../src/index.js";

const mix = (volume = 100, mute = false, solo = false) => ({ volume, mute, solo });

describe("파트 믹서", () => {
  it("설정이 없으면 모두 1", () => expect(partGains(["a", "b"], {})).toEqual([1, 1]));
  it("음량은 제곱", () => expect(partGains(["a", "b"], { a: mix(50), b: mix(150) })).toEqual([0.25, 2.25]));
  it("솔로가 있으면 솔로만", () => expect(partGains(["a", "b", "c"], { b: mix(100, false, true) })).toEqual([0, 1, 0]));
  it("음소거는 솔로보다 앞선다", () => expect(partGains(["a", "b"], { a: mix(100, true, true) })).toEqual([0, 0]));
});
