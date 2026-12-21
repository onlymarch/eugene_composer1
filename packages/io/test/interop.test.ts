/** MuseScore 왕복에서 찾은 결함의 회귀 시험. MuseScore 없이 돈다. */
import { sequentialIds } from "@composer-ai/score-model";
import { Midi } from "@tonejs/midi";
import { DOMParser } from "@xmldom/xmldom";
import { describe, expect, it } from "vitest";
import { exportMusicXML, importMidi, importMusicXML, parseXml, TEST_SCORES } from "../src/index.js";

describe("다른 프로그램과의 호환", () => {
  it("octave-change만 있는 이조(콘트라베이스)를 가져온다", () => {
    const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Contrabass</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>F</sign><line>4</line></clef><transpose><diatonic>0</diatonic><chromatic>0</chromatic><octave-change>-1</octave-change></transpose></attributes><note><pitch><step>C</step><octave>3</octave></pitch><duration>4</duration><type>whole</type></note></measure></part></score-partwise>`;
    const { project } = importMusicXML(parseXml(xml, DOMParser as never), sequentialIds("o"));
    expect(project.parts[0]!.instrument.id).toBe("contrabass");
    expect(project.parts[0]!.instrument.transposition).toEqual({ diatonic: -7, chromatic: -12 });
  });

  it("타악기 음표마다 악기 참조를 쓰고, 다른 악기에는 쓰지 않는다", () => {
    const xml = exportMusicXML(TEST_SCORES.percussion!(sequentialIds("p")));
    const unpitched = xml.match(/<note[^>]*>(<chord\/>)?<unpitched>.*?<\/note>/g)!;
    expect(unpitched.length).toBeGreaterThan(10);
    expect(unpitched.every((n) => /<instrument id="P\d+-I1"\/><voice>/.test(n))).toBe(true);
    expect((xml.match(/<instrument id=/g) ?? []).length).toBe(unpitched.length);
  });

  it("MIDI: 이름 없는 같은 채널 트랙 2개는 피아노 한 대의 두 오선, 드럼 트랙 여러 개는 키별 한 파트", () => {
    const m = new Midi();
    m.header.setTempo(100);
    const add = (channel: number, notes: number[]) => {
      const t = m.addTrack();
      t.channel = channel;
      notes.forEach((midi, i) => t.addNote({ midi, ticks: i * 480, durationTicks: 480 }));
    };
    add(0, [72, 55, 72, 72]); // 위 오선 (C4 아래 음이 섞여도 오선을 옮기지 않는다)
    add(0, [48, 64, 48, 48]); // 아래 오선
    add(9, [38, 38]);
    add(9, [38, 38, 38]);
    const { project, report } = importMidi(m.toArray(), { ids: sequentialIds("m") });
    expect(project.parts.map((p) => p.instrument.id)).toEqual(["piano", "snare-drum"]);
    const lowest = project.parts[0]!.staves.map((s) => s.voices[0]!.events.filter((e) => e.kind === "chord").length);
    expect(lowest).toEqual([4, 4]);
    expect(report.notes.join(" ")).toContain("대보표");
  });

  it("MIDI: 이름 없는 합창 트랙은 평균 음높이로 성부를 고른다", () => {
    const m = new Midi();
    [76, 67, 60, 45].forEach((midi, i) => {
      const t = m.addTrack();
      t.channel = i;
      t.instrument.number = 52;
      t.addNote({ midi, ticks: 0, durationTicks: 1920 });
    });
    const { project } = importMidi(m.toArray(), { ids: sequentialIds("c") });
    expect(project.parts.map((p) => p.instrument.id)).toEqual(["soprano", "alto", "tenor", "bass-voice"]);
  });
});
