import { describe, expect, it } from "vitest";
import { buildPerformance, type MeasureStructure, playOrder } from "../src/index.js";
import { chord, pianoProject, q } from "./helpers.js";

/** 마디를 1부터 세어 비교한다. */
const order = (...measures: MeasureStructure[]) => playOrder(measures).map((i) => i + 1).join(" ");
const _: MeasureStructure = {};

describe("재생 순서", () => {
  it("표시가 없으면 적힌 순서", () => expect(order(_, _, _)).toBe("1 2 3"));
  it("도돌이: 시작 표가 없으면 처음부터", () => expect(order(_, { repeatEnd: true }, _)).toBe("1 2 1 2 3"));
  it("도돌이 시작·끝", () => expect(order(_, { repeatStart: true }, { repeatEnd: true }, _)).toBe("1 2 3 2 3 4"));
  it("도돌이 두 구간", () => expect(order({ repeatEnd: true }, { repeatStart: true, repeatEnd: true })).toBe("1 1 2 2"));
  it("1·2번 괄호", () => expect(order({ repeatStart: true }, { ending: [1], repeatEnd: true }, { ending: [2] }, _)).toBe("1 2 1 3 4"));
  it("1,2번 괄호와 3번", () => expect(order(_, { ending: [1, 2], repeatEnd: true }, { ending: [3] })).toBe("1 2 1 2 1 3"));
  it("D.C. al Fine", () => expect(order(_, { jump: "fine" }, _, { jump: "dc-al-fine" })).toBe("1 2 3 4 1 2"));
  it("Fine은 돌아가기 전에는 무시", () => expect(order({ jump: "fine" }, _)).toBe("1 2"));
  it("D.C.는 한 번만", () => expect(order(_, { jump: "dc" })).toBe("1 2 1 2"));
  it("D.S. al Coda와 To Coda", () =>
    expect(order(_, { segno: true }, { jump: "to-coda" }, { jump: "ds-al-coda" }, { coda: true })).toBe("1 2 3 4 2 3 5"));
  it("To Coda 없이 Coda 표지 둘", () => expect(order({ coda: true }, _, { jump: "dc-al-coda" }, { coda: true })).toBe("1 2 3 4"));
  it("Coda가 없으면 al Coda 지시는 끝까지 연주", () => expect(order(_, { jump: "dc-al-coda" })).toBe("1 2 1 2"));
  it("돌아간 뒤에는 도돌이를 하지 않고 마지막 괄호를 연주", () =>
    expect(order({ repeatStart: true }, { ending: [1], repeatEnd: true }, { ending: [2] }, { jump: "dc" })).toBe("1 2 1 3 4 1 3 4"));
});

describe("펼친 연주", () => {
  it("도돌이한 마디의 음이 두 번 나오고, 도돌이를 건너는 붙임줄은 이어지지 않는다", () => {
    const s = pianoProject(2);
    const tied = chord(s.ids, s.m(0), q(0), "whole", ["C5"]);
    if (tied.kind === "chord") tied.notes[0]!.tieToNext = true;
    s.rh.voices[0]!.events = [tied, chord(s.ids, s.m(1), q(0), "whole", ["C5"])];
    s.project.measures[0]!.repeatEnd = true;
    const notes = buildPerformance(s.project, undefined, playOrder(s.project.measures));
    // 첫 번째 1마디의 붙임줄은 되돌아가며 끊기고, 두 번째 1마디는 2마디와 이어진다
    expect(notes.map((n) => [n.start.n / n.start.d, n.writtenEnd.n / n.writtenEnd.d])).toEqual([[0, 1], [1, 3]]);
    expect(buildPerformance(s.project)).toHaveLength(1);
  });

  it("번호 괄호를 건너뛰어도 2번 괄호로 붙임줄이 이어진다", () => {
    const s = pianoProject(3);
    const tied = chord(s.ids, s.m(0), q(0), "whole", ["C5"]);
    if (tied.kind === "chord") tied.notes[0]!.tieToNext = true;
    s.rh.voices[0]!.events = [tied, chord(s.ids, s.m(2), q(0), "whole", ["C5"])];
    Object.assign(s.project.measures[1]!, { ending: [1], repeatEnd: true });
    s.project.measures[2]!.ending = [2];
    const notes = buildPerformance(s.project, undefined, playOrder(s.project.measures));
    expect(notes.map((n) => [n.start.n / n.start.d, n.writtenEnd.n / n.writtenEnd.d])).toEqual([[0, 1], [2, 4]]);
  });
});
