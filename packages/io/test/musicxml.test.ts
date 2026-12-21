import { describe, expect, it } from "vitest";
import { beamGroups, beamStates, dur, sequentialIds, type VoiceEvent, frac } from "@composer-ai/score-model";
import { exportMusicXML, largePiano, TEST_SCORES } from "../src/index.js";

const ev = (value: Parameters<typeof dur>[0], i: number): VoiceEvent => ({
  id: `e${i}`,
  kind: "chord",
  position: { measureId: "m", offset: frac(i, 16) },
  duration: dur(value),
  notes: [],
});

describe("빔 단계 상태 (MusicXML <beam>)", () => {
  it("8분 + 16분 2개: 1단계 begin/continue/end, 2단계 begin/end", () => {
    expect(beamStates([ev("eighth", 0), ev("16th", 2), ev("16th", 3)])).toEqual([
      ["begin"],
      ["continue", "begin"],
      ["end", "end"],
    ]);
  });
  it("점8분 + 16분: 16분음표는 2단계 backward hook", () => {
    expect(beamStates([ev("eighth", 0), ev("16th", 3)])).toEqual([["begin"], ["end", "backward hook"]]);
  });
});

describe("빔 묶음과 잇단음표", () => {
  it("박 경계를 넘는 4:3 잇단음표는 묶음 전체를 한 빔으로, 뒤 잇단음표와는 잇지 않는다", () => {
    const p = TEST_SCORES.tuplets(sequentialIds("t"));
    const m2 = p.measures[2]!.id;
    const evs = p.parts[0]!.staves[0]!.voices[0]!.events.filter((e) => e.position.measureId === m2);
    const groups = beamGroups(evs, frac(1, 4)).map((g) => g.map((id) => evs.find((e) => e.id === id)!.tupletGroupId ?? "-"));
    expect(groups.map((g) => [new Set(g).size, g.length])).toEqual([[1, 4], [1, 7]]);
  });
});

describe("MusicXML 내보내기", () => {
  const all = { ...TEST_SCORES, large: (ids: () => string) => largePiano(12, ids) };
  for (const [name, make] of Object.entries(all)) {
    it(`${name}: 모든 음표·쉼표가 id 속성과 함께 내보내진다`, () => {
      const project = make(sequentialIds(name));
      const xml = exportMusicXML(project);
      let expected = 0;
      for (const part of project.parts)
        for (const s of part.staves)
          for (const v of s.voices) for (const e of v.events) expected += e.kind === "chord" ? e.notes.length : 1;
      const withId = [...xml.matchAll(/<note id="/g)].length;
      expect(withId).toBe(expected);
      expect(xml).toContain('<score-partwise version="4.0">');
    });
  }

  it("성부 2개인 마디만 기둥 방향 고정(성부 1 위, 성부 2 아래), 성부 번호는 오선마다 고유", () => {
    const xml = exportMusicXML(TEST_SCORES.voices(sequentialIds("v")));
    const m1 = xml.split("<measure ")[1]!;
    const m2 = xml.split("<measure ")[2]!;
    expect([...m1.matchAll(/<voice>1<\/voice>.*?<stem>(\w+)<\/stem>/g)].map((x) => x[1])).toEqual(["up", "up", "up"]);
    expect([...m1.matchAll(/<voice>2<\/voice>.*?<stem>(\w+)<\/stem>/g)].map((x) => x[1])).toEqual(["down", "down", "down"]);
    expect(m1).toContain("<voice>5</voice>"); // 왼손(오선 2) 성부 1
    expect(m2).not.toContain("<stem>");
    expect(m1).toContain("<backup>");
  });

  it("성부 쉼표 숨기기 → print-object=\"no\", 수동 빔 join → 박을 넘어 한 빔", () => {
    const p = structuredClone(TEST_SCORES.voices(sequentialIds("v"))); // 시험 악보는 얼린 객체라 복사해서 고친다
    const v2 = p.parts[0]!.staves[0]!.voices.find((v) => v.number === 2)!;
    v2.hideRests = true;
    v2.events.push({ id: "rest-x", kind: "rest", position: { measureId: p.measures[1]!.id, offset: frac(0) }, duration: dur("whole") });
    let xml = exportMusicXML(p);
    expect(xml).toContain('<note id="rest-x" print-object="no"><rest/>');
    // 성부 1 쉼표는 그대로 보인다
    expect([...xml.matchAll(/print-object="no"/g)]).toHaveLength(1);

    const r = structuredClone(TEST_SCORES.rhythms(sequentialIds("r")));
    const m0 = r.measures[0]!.id;
    const v = r.parts[0]!.staves[0]!.voices[0]!;
    const before = (exportMusicXML(r).split("<measure ")[1]!.match(/<beam number="1">begin<\/beam>/g) ?? []).length;
    // 셋잇단 마지막 음(C5) 다음 16분음표 D5를 셋잇단 쪽에 잇는다.
    const d5 = v.events.find((e) => e.position.measureId === m0 && e.kind === "chord" && e.notes[0]!.pitch.step === "D")!;
    d5.beam = "join";
    xml = exportMusicXML(r);
    const after = (xml.split("<measure ")[1]!.match(/<beam number="1">begin<\/beam>/g) ?? []).length;
    expect(after).toBe(before - 1);
  });

  it("피아노 대보표: <staves>2</staves>, 두 음자리표에 오선 번호가 붙는다", () => {
    const xml = exportMusicXML(TEST_SCORES.piano8(sequentialIds("p")));
    expect(xml).toContain("<staves>2</staves>");
    expect(xml).toContain('<clef number="1"><sign>G</sign><line>2</line></clef>');
    expect(xml).toContain('<clef number="2"><sign>F</sign><line>4</line></clef>');
  });

  it("B♭ 클라리넷: 기보 조표 G장조(+1)와 <transpose>를 쓴다", () => {
    const xml = exportMusicXML(TEST_SCORES.chamber(sequentialIds("c")));
    const p1 = xml.slice(xml.indexOf('<part id="P1">'), xml.indexOf('<part id="P2">'));
    expect(p1).toContain("<fifths>1</fifths>");
    expect(p1).toContain("<transpose><diatonic>-1</diatonic><chromatic>-2</chromatic></transpose>");
  });

  it("셋잇단음표·붙임줄: time-modification, tuplet start/stop, tie start/stop", () => {
    const xml = exportMusicXML(TEST_SCORES.rhythms(sequentialIds("r")));
    expect([...xml.matchAll(/<tuplet type="start"/g)]).toHaveLength(2);
    expect([...xml.matchAll(/<tuplet type="stop"/g)]).toHaveLength(2);
    expect(xml).toContain('<tie type="start"/>');
    expect(xml).toContain('<tie type="stop"/>');
    expect(xml).toContain("<actual-notes>3</actual-notes><normal-notes>2</normal-notes>");
  });
});
