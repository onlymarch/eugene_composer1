import { describe, expect, it } from "vitest";
import { beamGroups, beamStates, concertPitchView, createEditorState, dur, execute, sequentialIds, type VoiceEvent, frac, parseProject, serializeProject } from "@composer-ai/score-model";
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
      // 첫 성부가 빈 마디에는 온쉼표가 하나씩 나간다.
      for (const part of project.parts)
        for (const s of part.staves)
          for (const m of project.measures) if (!s.voices[0]?.events.some((e) => e.position.measureId === m.id)) expected += 1;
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

describe("표현 기호 내보내기 (M3-b)", () => {
  const xml = exportMusicXML(TEST_SCORES.expressions(sequentialIds("x")));
  const measures = xml.slice(xml.indexOf('<part id="P1">')).split("<measure ").slice(1);

  it("아티큘레이션·장식음·페르마타가 <notations> 안에 들어간다", () => {
    expect(measures[0]).toContain("<articulations><staccato/></articulations>");
    expect(measures[0]).toContain('<articulations><strong-accent type="up"/><staccato/></articulations>');
    expect(measures[2]).toContain("<ornaments><trill-mark/></ornaments>");
    expect(measures[2]).toContain("<ornaments><turn/></ornaments>");
    expect(measures[4]).toContain('<fermata type="upright"/>');
  });

  it("이음줄 둘: 시작·끝이 같은 번호로 짝지어진다", () => {
    const m = measures[1]!;
    const starts = [...m.matchAll(/<slur type="start" number="(\d)"/g)].map((x) => x[1]);
    const stops = [...m.matchAll(/<slur type="stop" number="(\d)"/g)].map((x) => x[1]);
    expect(starts).toHaveLength(2);
    expect(stops.sort()).toEqual([...starts].sort());
  });

  it("셈여림·헤어핀·글자·페달·옥타브 선이 <direction>으로 나가고 시작·끝이 짝을 이룬다", () => {
    expect(measures[0]).toContain("<dynamics><p/></dynamics>");
    expect(measures[0]).toContain("<words>dolce</words>");
    expect([...xml.matchAll(/<wedge type="(crescendo|diminuendo)"/g)]).toHaveLength(2);
    expect([...xml.matchAll(/<wedge type="stop"/g)]).toHaveLength(2);
    expect([...xml.matchAll(/<pedal type="start"/g)]).toHaveLength(1);
    expect([...xml.matchAll(/<pedal type="stop"/g)]).toHaveLength(1);
    expect(measures[3]).toContain('<octave-shift type="down" size="8"');
    expect(measures[3]).toContain('<octave-shift type="stop" size="8"');
    // 옥타브 선 안의 음높이는 실제 음(E6)을 그대로 쓴다 (MusicXML 규격).
    expect(measures[3]).toContain("<step>E</step><octave>6</octave>");
    // 빈 마디(6마디)에도 셈여림이 들어간다.
    expect(measures[5]).toContain("<dynamics><pp/></dynamics>");
  });

  it("프로젝트 파일 저장·읽기에서 기호와 마디 구조가 그대로 남는다", () => {
    const p = TEST_SCORES.expressions(sequentialIds("x"));
    const canon = (v: unknown): string =>
      Array.isArray(v)
        ? `[${v.map(canon).join(",")}]`
        : v && typeof v === "object"
          ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon((v as Record<string, unknown>)[k])}`).join(",")}}`
          : JSON.stringify(v);
    const { project, issues } = parseProject(serializeProject(p));
    expect(issues.filter((i) => i.severity === "error")).toEqual([]);
    expect(canon(project)).toBe(canon(p));
    expect(project.parts[0]!.staves[0]!.marks).toHaveLength(9);
  });

  it("방향 기호는 그 위치의 음표보다 앞에 나온다", () => {
    const m = measures[0]!;
    expect(m.indexOf("<dynamics>")).toBeLessThan(m.indexOf("<note"));
  });

  it("도돌이표·번호 괄호·Segno·Coda·Fine·D.S.", () => {
    expect(measures[0]).toContain('<repeat direction="forward"/>');
    expect(measures[1]).toContain('<ending number="1" type="start">1.</ending>');
    expect(measures[1]).toContain('<ending number="1" type="stop"/><repeat direction="backward"/>');
    expect(measures[2]).toContain('<ending number="2" type="discontinue"/>');
    expect(measures[3]).toContain("<segno/>");
    expect(measures[3]).toContain("<bar-style>light-light</bar-style>");
    expect(measures[4]).toContain('<sound fine="yes"/>');
    expect(measures[5]).toContain("<coda/>");
    expect(measures[5]).toContain('<words>D.S. al Fine</words>');
    expect(measures[5]).toContain("<bar-style>light-heavy</bar-style>");
  });
});

describe("편성과 레이아웃 (M3-c)", () => {
  const p = TEST_SCORES.ensemble(sequentialIds("n"));
  const xml = exportMusicXML(p);

  it("같은 계열이 이어지면 꺾쇠 그룹: 목관(플루트~클라리넷)·금관·성악·현", () => {
    const list = xml.slice(xml.indexOf("<part-list>"), xml.indexOf("</part-list>"));
    const starts = [...list.matchAll(/<part-group type="start" number="(\d)">/g)].map((x) => x[1]);
    expect(starts).toEqual(["1", "2", "3", "4"]);
    // 그룹 1은 P1(플루트) 앞에서 시작해 P3(클라리넷) 뒤에서 끝난다.
    expect(list.indexOf('<part-group type="start" number="1">')).toBeLessThan(list.indexOf('<score-part id="P1">'));
    expect(list.indexOf('<part-group type="stop" number="1"/>')).toBeGreaterThan(list.indexOf('<score-part id="P3">'));
    expect(list.indexOf('<part-group type="stop" number="1"/>')).toBeLessThan(list.indexOf('<score-part id="P4">'));
    // 성악 그룹은 세로줄을 오선마다 끊는다.
    expect(list).toContain('<part-group type="start" number="3"><group-symbol>bracket</group-symbol><group-barline>no</group-barline>');
  });

  it("줄바꿈: 3마디에 <print new-system>이 모든 파트에 들어간다", () => {
    expect([...xml.matchAll(/<measure number="3">\n<print new-system="yes"\/>/g)]).toHaveLength(p.parts.length);
    expect(xml.match(/<print new-system/g)).toHaveLength(p.parts.length);
  });

  it("실음 보기 사본: 이조 악기만 실음으로, ID 유지, 옥타브 이조(콘트라베이스)는 기보 옥타브 유지, 원본 불변", () => {
    const v = concertPitchView(p);
    const first = (proj: typeof p, id: string) => {
      const part = proj.parts.find((x) => x.instrument.id === id)!;
      const e = part.staves[0]!.voices[0]!.events.find((x) => x.kind === "chord")!;
      return e.kind === "chord" ? { id: e.notes[0]!.id, ...e.notes[0]!.pitch, tr: part.instrument.transposition } : null;
    };
    expect(first(v, "clarinet-bb")).toMatchObject({ id: first(p, "clarinet-bb")!.id, step: "C", octave: 5, tr: { diatonic: 0, chromatic: 0 } });
    expect(first(v, "horn-f")).toMatchObject({ step: "G", octave: 4 });
    expect(first(v, "contrabass")).toMatchObject({ step: "C", octave: 3, tr: { diatonic: -7, chromatic: -12 } });
    expect(first(p, "clarinet-bb")).toMatchObject({ step: "D", octave: 5 });
    const vx = exportMusicXML(v);
    const cl = vx.slice(vx.indexOf('<part id="P3">'), vx.indexOf('<part id="P4">'));
    expect(cl).toContain("<fifths>0</fifths>");
    expect(cl).not.toContain("<transpose>");
  });

  it("파트 이름 바꾸기 명령", () => {
    const r = execute(createEditorState(p), [{ type: "renamePart", partId: p.parts[9]!.id, name: "Violin I", abbreviation: "Vln. I" }], "t", () => "t");
    expect(r.ok && r.state.project.parts[9]!.name).toBe("Violin I");
  });
});

describe("음높이 없는 타악기 내보내기 (M3 잔여)", () => {
  const xml = exportMusicXML(TEST_SCORES.percussion(sequentialIds("pc")));
  const part = (n: number) => xml.slice(xml.indexOf(`<part id="P${n}">`), xml.indexOf("</part>", xml.indexOf(`<part id="P${n}">`)));
  it("스네어 파트는 <unpitched> 표시 위치·타악기 음자리표·한 줄 오선·조표 0을 쓰고 <pitch>를 쓰지 않는다", () => {
    const sd = part(2);
    expect(sd).toContain("<unpitched><display-step>E</display-step><display-octave>4</display-octave></unpitched>");
    expect(sd).not.toContain("<pitch>");
    expect(sd).toContain("<sign>percussion</sign>");
    expect(sd).toContain("<staff-details><staff-lines>1</staff-lines></staff-details>");
    expect(part(1)).not.toContain("<staff-lines>");
    expect(sd).toContain("<fifths>0</fifths>");
    expect(part(1)).toContain("<fifths>2</fifths>"); // 팀파니는 음높이 있는 악기
  });
  it("part-list에 GM 타악기 채널 10과 midi-unpitched(키+1)를 쓴다", () => {
    expect(xml).toContain("<midi-channel>10</midi-channel><midi-unpitched>39</midi-unpitched>");
    expect(xml).toContain("<midi-unpitched>37</midi-unpitched>");
  });
});
