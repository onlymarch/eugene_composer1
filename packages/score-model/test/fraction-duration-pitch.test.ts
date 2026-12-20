import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  add,
  CLEFS,
  dur,
  durationLength,
  eq,
  frac,
  intervalFifths,
  isNormalized,
  keySignatureAlter,
  parsePitch,
  pitchAtStaffPosition,
  staffPosition,
  sub,
  sum,
  toMidi,
  transposePitch,
} from "../src/index.js";

describe("Fraction (정확한 시간 단위)", () => {
  it("항상 기약분수로 정규화한다", () => {
    expect(frac(2, 4)).toEqual({ n: 1, d: 2 });
    expect(frac(3, -6)).toEqual({ n: -1, d: 2 });
    expect(frac(0, 5)).toEqual({ n: 0, d: 1 });
  });

  it("셋잇단 8분음표 300개를 더해도 오차 없이 정확히 25온음표가 된다", () => {
    const triplet8 = durationLength(dur("eighth", 0, { actual: 3, normal: 2 }));
    const total = sum(Array.from({ length: 300 }, () => triplet8));
    expect(total).toEqual(frac(25));
    // 비교: 부동소수점은 누적 오차가 생긴다
    let f = 0;
    for (let i = 0; i < 300; i++) f += 1 / 12;
    expect(f).not.toBe(25);
  });

  it("속성: (a + b) − b = a, 결과는 항상 정규화 상태", () => {
    const small = fc.integer({ min: -1000, max: 1000 });
    const den = fc.integer({ min: 1, max: 1000 });
    fc.assert(
      fc.property(small, den, small, den, (an, ad, bn, bd) => {
        const a = frac(an, ad);
        const b = frac(bn, bd);
        const r = sub(add(a, b), b);
        return eq(r, a) && isNormalized(r);
      }),
    );
  });
});

describe("Duration", () => {
  it.each([
    ["whole", 0, undefined, frac(1)],
    ["quarter", 1, undefined, frac(3, 8)],
    ["quarter", 2, undefined, frac(7, 16)],
    ["eighth", 0, { actual: 3, normal: 2 }, frac(1, 12)],
    ["16th", 0, { actual: 5, normal: 4 }, frac(1, 20)],
  ] as const)("%s, 점 %i개, 잇단 %o → %o", (v, dots, t, expected) => {
    expect(durationLength(dur(v, dots, t))).toEqual(expected);
  });
});

describe("Pitch", () => {
  it("MIDI 번호: C4 = 60, A4 = 69, B#3 = 60, Cb4 = 59", () => {
    expect(toMidi(parsePitch("C4"))).toBe(60);
    expect(toMidi(parsePitch("A4"))).toBe(69);
    expect(toMidi(parsePitch("B#3"))).toBe(60);
    expect(toMidi(parsePitch("Cb4"))).toBe(59);
  });

  it("이조: B♭ 클라리넷 기보 D4 → 실음 C4, F 호른 기보 G4 → 실음 C4", () => {
    expect(transposePitch(parsePitch("D4"), { diatonic: -1, chromatic: -2 })).toEqual(parsePitch("C4"));
    expect(transposePitch(parsePitch("G4"), { diatonic: -4, chromatic: -7 })).toEqual(parsePitch("C4"));
    // 철자 보존: F#4를 장2도 위로 → G#4 (A♭4 아님)
    expect(transposePitch(parsePitch("F#4"), { diatonic: 1, chromatic: 2 })).toEqual(parsePitch("G#4"));
  });

  it("조표 변화량: G장조(+1)는 F#, F장조(-1)는 B♭, E♭장조(-3)는 B·E·A", () => {
    expect(keySignatureAlter(1, "F")).toBe(1);
    expect(keySignatureAlter(1, "C")).toBe(0);
    expect(keySignatureAlter(-1, "B")).toBe(-1);
    expect(["B", "E", "A", "D"].map((s) => keySignatureAlter(-3, s as "B"))).toEqual([-1, -1, -1, 0]);
  });

  it("음정의 5도권 이동량", () => {
    expect(intervalFifths({ diatonic: 1, chromatic: 2 })).toBe(2); // 장2도
    expect(intervalFifths({ diatonic: 4, chromatic: 7 })).toBe(1); // 완전5도
    expect(intervalFifths({ diatonic: 3, chromatic: 5 })).toBe(-1); // 완전4도
  });
});

describe("Clef (음자리표별 오선 위치)", () => {
  it("맨 아래 줄 = 0: 높은음 E4, 낮은음 G2, 알토 F3, 테너 D3", () => {
    expect(staffPosition(parsePitch("E4"), CLEFS.treble)).toBe(0);
    expect(staffPosition(parsePitch("G2"), CLEFS.bass)).toBe(0);
    expect(staffPosition(parsePitch("F3"), CLEFS.alto)).toBe(0);
    expect(staffPosition(parsePitch("D3"), CLEFS.tenor)).toBe(0);
  });

  it("가온 C의 위치: 높은음 덧줄 1(-2), 낮은음 덧줄 1(10), 알토 셋째 줄(4)", () => {
    const c4 = parsePitch("C4");
    expect(staffPosition(c4, CLEFS.treble)).toBe(-2);
    expect(staffPosition(c4, CLEFS.bass)).toBe(10);
    expect(staffPosition(c4, CLEFS.alto)).toBe(4);
  });

  it("8vb 높은음자리표는 한 옥타브 아래 음을 같은 위치에 그린다", () => {
    expect(staffPosition(parsePitch("E3"), CLEFS.treble8vb)).toBe(0);
  });

  it("속성: pitchAtStaffPosition은 staffPosition의 역함수", () => {
    for (const clef of [CLEFS.treble, CLEFS.bass, CLEFS.alto, CLEFS.tenor, CLEFS.treble8vb]) {
      for (let pos = -12; pos <= 20; pos++) {
        const p = pitchAtStaffPosition(pos, clef);
        expect(staffPosition(p, clef)).toBe(pos);
      }
    }
  });
});

import { randomId } from "../src/index.js";
describe("ID 생성", () => {
  it("무작위 ID는 XML ID 규칙(문자로 시작)을 따른다", () => {
    for (let i = 0; i < 200; i++) expect(randomId()).toMatch(/^[A-Za-z_][A-Za-z0-9_.-]*$/);
  });
});
