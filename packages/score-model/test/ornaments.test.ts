import { describe, expect, it } from "vitest";
import { buildPerformance, neighbor, playOrder, type StaffMark } from "../src/index.js";
import { chord, pianoProject, q } from "./helpers.js";

const perform = (s: ReturnType<typeof pianoProject>) => buildPerformance(s.project, undefined, playOrder(s.project.measures), { playback: true });
const rows = (s: ReturnType<typeof pianoProject>) => perform(s).map((n) => [n.midi, n.start.n / n.start.d, n.end.n / n.end.d]);
const pitch = (step: "C" | "E" | "F" | "B", octave: number) => ({ step, octave, alter: 0 as const });

describe("장식음", () => {
  it("이웃음은 조표를 따른다", () => {
    expect(neighbor(pitch("E", 5), 1, 1)).toBe(78); // G장조: E 위는 F♯
    expect(neighbor(pitch("B", 4), 1, 0)).toBe(72); // 옥타브를 넘는다
    expect(neighbor(pitch("C", 5), -1, -1)).toBe(70); // F장조: C 아래는 B♭
    expect(neighbor(pitch("F", 4), 1, 0)).toBe(67);
  });

  const one = (mark: "trill" | "mordent" | "inverted-mordent" | "turn") => {
    const s = pianoProject(1);
    const e = chord(s.ids, s.m(0), q(0), "half", ["C5"]);
    if (e.kind === "chord") e.marks = [mark];
    s.rh.voices[0]!.events = [e];
    return perform(s);
  };

  it("트릴: 으뜸음에서 시작·끝, 윗음과 번갈아, 전체 길이를 채운다", () => {
    const n = one("trill");
    expect(n.length % 2).toBe(1);
    expect(n.length).toBeGreaterThan(8);
    expect(n.map((x) => x.midi).slice(0, 3)).toEqual([72, 74, 72]);
    expect(n.at(-1)!.midi).toBe(72);
    expect(n.at(-1)!.end).toEqual({ n: 1, d: 2 });
    expect(new Set(n.map((x) => x.noteIds[0])).size).toBe(1);
  });

  it("모르덴트·프랄트릴러·턴의 음 순서", () => {
    expect(one("mordent").map((x) => x.midi)).toEqual([72, 71, 72]);
    expect(one("inverted-mordent").map((x) => x.midi)).toEqual([72, 74, 72]);
    expect(one("turn").map((x) => x.midi)).toEqual([74, 72, 71, 72]);
  });

  it("화음은 맨 윗음만 꾸미고, playback이 아니면 풀지 않는다", () => {
    const s = pianoProject(1);
    const e = chord(s.ids, s.m(0), q(0), "half", ["C5", "E5"]);
    if (e.kind === "chord") e.marks = ["inverted-mordent"];
    s.rh.voices[0]!.events = [e];
    expect(perform(s).filter((n) => n.midi === 72)).toHaveLength(1);
    expect(perform(s)).toHaveLength(4);
    expect(buildPerformance(s.project)).toHaveLength(2);
  });
});

describe("페달", () => {
  const withPedal = (measures: number) => {
    const s = pianoProject(measures);
    const pedal: StaffMark = { id: "ped", kind: "pedal", start: { measureId: s.m(0), offset: q(0) }, end: { measureId: s.m(0), offset: q(3) } };
    s.lh.marks = [pedal];
    return s;
  };

  it("페달 안에서 끝난 음은 발을 뗄 때까지, 같은 음을 다시 치면 거기까지. 다른 오선에도 적용", () => {
    const s = withPedal(1);
    s.rh.voices[0]!.events = [chord(s.ids, s.m(0), q(0), "quarter", ["C5"]), chord(s.ids, s.m(0), q(1), "quarter", ["E5"]), chord(s.ids, s.m(0), q(2), "quarter", ["C5"]), chord(s.ids, s.m(0), q(3), "quarter", ["G5"])];
    expect(rows(s)).toEqual([
      [72, 0, 0.5], // 3박에 다시 친다
      [76, 0.25, 0.75],
      [72, 0.5, 0.75],
      [79, 0.75, 1],
    ]);
    expect(buildPerformance(s.project)[0]!.end).toEqual({ n: 1, d: 4 });
  });

  it("도돌이하면 페달도 다시 밟는다", () => {
    const s = withPedal(1);
    s.project.measures[0]!.repeatEnd = true;
    s.rh.voices[0]!.events = [chord(s.ids, s.m(0), q(0), "quarter", ["C5"])];
    expect(rows(s)).toEqual([[72, 0, 0.75], [72, 1, 1.75]]);
  });
});
