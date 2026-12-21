import { Midi } from "@tonejs/midi";
import { describe, expect, it } from "vitest";
import { buildPerformance, sequentialIds, toNumber, type Project } from "@composer-ai/score-model";
import { exportMidi, exportMusicXML, importMidi, largePiano, MidiImportError, TEST_SCORES } from "../src/index.js";

/**
 * 파트별 연주 결과: "음높이@시작-끝" (온음표 단위, 붙임줄은 합쳐진 상태).
 * 같은 파트에서 같은 음높이가 겹치면(두 성부의 같은 음) 한 음으로 합친다: MIDI 한 채널은 같은 음의 겹침을 나타내지 못하고,
 * 가져오기도 한 오선을 한 성부로 적기 때문이다.
 */
const perf = (p: Project) => {
  const raw = p.parts.map(() => new Map<number, [number, number][]>());
  for (const n of buildPerformance(p)) {
    const m = raw[n.partIndex]!;
    (m.get(n.midi) ?? m.set(n.midi, []).get(n.midi)!).push([toNumber(n.start), toNumber(n.end)]);
  }
  return raw.map((m) => {
    const out: string[] = [];
    for (const [midi, iv] of m) {
      iv.sort((a, b) => a[0] - b[0]);
      let cur: [number, number] | null = null;
      for (const x of iv) {
        if (cur && x[0] < cur[1]) cur[1] = Math.max(cur[1], x[1]);
        else {
          if (cur) out.push(`${midi}@${cur[0]}-${cur[1]}`);
          cur = [...x];
        }
      }
      if (cur) out.push(`${midi}@${cur[0]}-${cur[1]}`);
    }
    return out.sort();
  });
};

describe("MIDI 가져오기 (M4): 내보내기 → 가져오기 왕복", () => {
  const all = { ...TEST_SCORES, large: (ids: () => string) => largePiano(12, ids) };
  for (const [name, make] of Object.entries(all)) {
    it(`${name}: 파트별 음높이·시작·끝이 같고 검증 오류 0건`, () => {
      const orig = make(sequentialIds(name));
      const { project, report } = importMidi(exportMidi(orig), { ids: sequentialIds("m") });
      expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(project.parts.map((p) => p.instrument.id)).toEqual(orig.parts.map((p) => p.instrument.id));
      if (name === "tuplets") {
        // 5·6·7잇단음표는 16분·셋잇단 격자에 없어 가까운 격자로 옮겨진다: 음높이는 같고 시작 이동은 32분음표(1/32) 이내.
        const a = buildPerformance(orig).sort((x, y) => toNumber(x.start) - toNumber(y.start) || x.midi - y.midi);
        const b = buildPerformance(project).sort((x, y) => toNumber(x.start) - toNumber(y.start) || x.midi - y.midi);
        expect(b.map((n) => n.midi).sort()).toEqual(a.map((n) => n.midi).sort());
        a.forEach((n, i) => expect(Math.abs(toNumber(n.start) - toNumber(b[i]!.start))).toBeLessThanOrEqual(1 / 32));
      } else expect(perf(project)).toEqual(perf(orig));
      expect(() => exportMusicXML(project)).not.toThrow();
    });
  }
});

describe("MIDI 가져오기: 박 정렬·셋잇단·철자·손 나누기", () => {
  const build = (fill: (m: Midi) => void) => {
    const m = new Midi();
    fill(m);
    return new Uint8Array(m.toArray());
  };
  it("사람이 친 것처럼 어긋난 시작을 16분 격자로 맞추고, 셋잇단 박을 알아본다", () => {
    const ppq = 480;
    const bytes = build((m) => {
      m.header.setTempo(100);
      const t = m.addTrack();
      t.instrument.number = 0;
      // 1박: 8분 두 개(조금 늦게), 2박: 8분 셋잇단 세 개, 3~4박: 2분음표
      for (const [tick, dur, midi] of [[12, 230, 72], [250, 220, 74], [ppq, 160, 76], [ppq + 160, 160, 77], [ppq + 320, 160, 79], [2 * ppq - 8, 2 * ppq, 59]] as const)
        t.addNote({ midi, ticks: tick, durationTicks: dur, velocity: 0.8 });
    });
    const { project, report } = importMidi(bytes, { ids: sequentialIds("q") });
    expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
    const [upper, lower] = project.parts[0]!.staves;
    const up = upper!.voices[0]!.events.map((e) => `${e.kind === "chord" ? e.notes.map((n) => n.pitch.step + n.pitch.octave).join("+") : "r"}:${e.duration.value}${e.duration.tuplet ? "3" : ""}`);
    expect(up).toEqual(["C5:eighth", "D5:eighth", "E5:eighth3", "F5:eighth3", "G5:eighth3", "r:half"]);
    // B3(59)는 손 나누기 기준(60) 미만이라 아래 오선
    const low = lower!.voices[0]!.events.map((e) => `${e.kind === "chord" ? e.notes.map((n) => n.pitch.step + n.pitch.octave).join("+") : "r"}:${e.duration.value}`);
    expect(low).toEqual(["r:half", "B3:half"]);
    expect(report.notes.some((n) => n.includes("셋잇단음표로 읽은 박 1개"))).toBe(true);
  });
  it("조표 방향으로 철자하고 B♭ 클라리넷은 기보음으로 옮긴다", () => {
    const bytes = build((m) => {
      m.header.keySignatures.push({ key: "Bb", scale: "major", ticks: 0 });
      const t = m.addTrack();
      t.name = "Clarinet in B♭";
      t.instrument.number = 71;
      t.addNote({ midi: 70, ticks: 0, durationTicks: 480 * 4, velocity: 0.8 }); // 실음 B♭4
    });
    // @tonejs/midi 2.0.28의 쓰기 기능은 ♭ 조를 잘못된 값(B♭ 장조 → 12)으로 쓴다. 규격대로 -2(0xFE)로 고친다.
    const i = bytes.findIndex((b, j) => b === 0xff && bytes[j + 1] === 0x59 && bytes[j + 2] === 2);
    bytes[i + 3] = 0xfe;
    const { project } = importMidi(bytes, { ids: sequentialIds("k") });
    expect(project.timeline.keySignatures[0]!.fifths).toBe(-2);
    const e = project.parts[0]!.staves[0]!.voices[0]!.events[0]!;
    expect(project.parts[0]!.instrument.id).toBe("clarinet-bb");
    expect(e.kind === "chord" && e.notes[0]!.pitch).toEqual({ step: "C", alter: 0, octave: 5 });
  });
  it("음표 없는 파일은 오류", () => {
    expect(() => importMidi(build(() => undefined))).toThrow(MidiImportError);
    expect(() => importMidi(new Uint8Array([1, 2, 3]))).toThrow(MidiImportError);
  });
});

describe("MIDI 가져오기: 연주처럼 어긋난 박", () => {
  for (const name of ["piano8", "rhythms", "chamber", "expressions"] as const) {
    it(`${name}: 시작·끝을 ±20틱(16분음표 = 120틱) 흔들어도 원래 연주 결과로 돌아온다`, () => {
      const orig = TEST_SCORES[name](sequentialIds(name));
      const m = new Midi(exportMidi(orig));
      let seed = 7;
      const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648) * 40 - 20;
      for (const t of m.tracks)
        for (const n of t.notes) {
          const s = Math.max(0, Math.round(n.ticks + rnd()));
          const e = Math.round(n.ticks + n.durationTicks + rnd());
          n.ticks = s;
          n.durationTicks = Math.max(10, e - s);
        }
      const { project, report } = importMidi(new Uint8Array(m.toArray()), { ids: sequentialIds("j") });
      expect(report.issues.filter((i) => i.severity === "error")).toEqual([]);
      expect(perf(project)).toEqual(perf(orig));
      expect(report.notes.some((x) => x.startsWith("박 정렬로 시작 위치를 옮긴 음"))).toBe(true);
    });
  }
});
