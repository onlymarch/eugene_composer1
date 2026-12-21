import {
  add,
  type Command,
  createEditorState,
  createPart,
  createProject,
  dur,
  durationLength,
  execute,
  type Fraction,
  frac,
  type IdGenerator,
  type NoteValue,
  parsePitch,
  type Project,
  randomId,
  type TupletRatio,
  ZERO,
  CLEFS,
  type EventMark,
  type StaffMark,
} from "@composer-ai/score-model";

/**
 * 렌더러 비교·호환성 시험용 표준 악보 (기획서 8.4 검수 매트릭스 기반).
 * 음악 내용은 시험 목적의 짧은 연습곡이며 기존 작품을 옮긴 것이 아니다.
 */

/** [음길이, 음높이 목록 | "r", 옵션] */
type Item = [NoteValue, string[] | "r", { dots?: number; tuplet?: TupletRatio; group?: string; tie?: boolean; marks?: EventMark[] }?];

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

class Builder {
  readonly commands: Command[] = [];
  private groups = new Map<string, string>();
  constructor(
    readonly project: Project,
    private ids: IdGenerator,
  ) {}

  /** partIdx·staffIdx·voiceNo 성부의 measure 마디에 offset부터 차례로 채운다. */
  seq(partIdx: number, staffIdx: number, voiceNo: number, measure: number, items: Item[], offset: Fraction = ZERO) {
    const staff = this.project.parts[partIdx]!.staves[staffIdx]!;
    let voice = staff.voices.find((v) => v.number === voiceNo);
    if (!voice) {
      voice = { id: this.ids(), number: voiceNo, events: [] };
      staff.voices.push(voice);
    }
    const measureId = this.project.measures[measure]!.id;
    let at = offset;
    for (const [value, pitches, o = {}] of items) {
      const duration = dur(value, o.dots ?? 0, o.tuplet);
      let tupletGroupId: string | undefined;
      if (o.group) {
        tupletGroupId = this.groups.get(o.group) ?? this.ids();
        this.groups.set(o.group, tupletGroupId);
      }
      const base = { id: this.ids(), position: { measureId, offset: at }, duration, ...(tupletGroupId ? { tupletGroupId } : {}) };
      this.commands.push({
        type: "insertEvent",
        voiceId: voice.id,
        event:
          pitches === "r"
            ? { ...base, kind: "rest" }
            : {
                ...base,
                kind: "chord",
                notes: pitches.map((p) => ({ id: this.ids(), pitch: parsePitch(p), ...(o.tie ? { tieToNext: true } : {}) })),
                ...(o.marks ? { marks: o.marks } : {}),
              },
      });
      at = add(at, durationLength(duration));
    }
    return this;
  }

  /** 오선 기호. 위치는 [마디 번호, 오프셋 분자, 분모]. */
  mark(partIdx: number, staffIdx: number, mark: DistributiveOmit<StaffMark, "id">) {
    const staffId = this.project.parts[partIdx]!.staves[staffIdx]!.id;
    return this.cmd({ type: "addStaffMark", staffId, mark: { ...mark, id: this.ids() } as StaffMark });
  }

  pos(measure: number, n = 0, d = 1) {
    return { measureId: this.project.measures[measure]!.id, offset: frac(n, d) };
  }

  cmd(c: Command) {
    this.commands.push(c);
    return this;
  }

  build(): Project {
    const r = execute(createEditorState(this.project), this.commands, "build", () => "2026-12-20T00:00:00.000Z");
    if (!r.ok) throw new Error(`test score invalid: ${JSON.stringify(r.errors)}`);
    return r.state.project;
  }
}

function base(title: string, measures: number, opts: Parameters<typeof createProject>[0] = {}, ids: IdGenerator = randomId) {
  return createProject({ title, measures, ids, now: () => "2026-12-20T00:00:00.000Z", ...opts });
}

const T3: TupletRatio = { actual: 3, normal: 2 };

/** 1. 피아노 8마디: 대보표, 양손 화음, 왼손 2성부, 임시표, 빔. */
export function pianoEight(ids: IdGenerator = randomId): Project {
  const p = base("Test 1 · Piano 8 bars", 8, { bpm: 96 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  const alberti = (lo: string, mid: string, hi: string): Item[] =>
    [lo, hi, mid, hi, lo, hi, mid, hi].map((x) => ["eighth", [x]] as Item);
  // 오른손
  b.seq(0, 0, 1, 0, [["quarter", ["E5"]], ["quarter", ["G5"]], ["quarter", ["C6"]], ["quarter", ["B5"]]]);
  b.seq(0, 0, 1, 1, [["half", ["A5"]], ["quarter", ["G5"]], ["eighth", ["F#5"]], ["eighth", ["G5"]]]);
  b.seq(0, 0, 1, 2, [["quarter", ["E5", "G5"]], ["quarter", ["D5", "F5"]], ["half", ["C5", "E5"]]]);
  b.seq(0, 0, 1, 3, [["quarter", ["D5"]], ["eighth", ["E5"]], ["eighth", ["F5"]], ["half", ["G5"]]]);
  b.seq(0, 0, 1, 4, [["quarter", ["A5"]], ["quarter", ["Bb5"]], ["quarter", ["A5"]], ["quarter", ["G5"]]]);
  b.seq(0, 0, 1, 5, [["quarter", ["F5"]], ["16th", ["E5"]], ["16th", ["F5"]], ["16th", ["G5"]], ["16th", ["E5"]], ["half", ["D5"]]]);
  b.seq(0, 0, 1, 6, [["quarter", ["C5", "E5", "G5"]], ["quarter", "r"], ["quarter", ["B4", "D5", "G5"]], ["quarter", "r"]]);
  b.seq(0, 0, 1, 7, [["whole", ["C5", "E5", "G5", "C6"]]]);
  // 왼손
  b.seq(0, 1, 1, 0, alberti("C3", "E3", "G3"));
  b.seq(0, 1, 1, 1, alberti("C3", "F3", "A3"));
  b.seq(0, 1, 1, 2, alberti("C3", "E3", "G3"));
  b.seq(0, 1, 1, 3, alberti("B2", "D3", "G3"));
  b.seq(0, 1, 1, 4, [["half", ["F3", "C4"]], ["half", ["C#3", "E3"]]]);
  // 6마디: 왼손 2성부 (위 성부 4분음표, 아래 성부 2분음표)
  b.seq(0, 1, 1, 5, [["quarter", ["A3"]], ["quarter", ["B3"]], ["quarter", ["C4"]], ["quarter", ["B3"]]]);
  b.seq(0, 1, 2, 5, [["half", ["F2"]], ["half", ["G2"]]]);
  b.seq(0, 1, 1, 6, [["quarter", ["C3"]], ["quarter", "r"], ["quarter", ["G2"]], ["quarter", "r"]]);
  b.seq(0, 1, 1, 7, [["whole", ["C2", "C3"]]]);
  return b.build();
}

/** 2. 조바꿈·박자 변경: G장조 4/4 → (3마디) B♭장조 3/4 → (5마디) 6/8, 템포 변경, 마디 중간 음자리표 변경. */
export function keyTimeChanges(ids: IdGenerator = randomId): Project {
  const p = base("Test 2 · Key & time changes", 6, { keyFifths: 1, bpm: 112 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const m = (i: number) => p.measures[i]!.id;
  const b = new Builder(p, ids);
  b.cmd({ type: "setKeySignature", id: ids(), measureId: m(2), fifths: -2, mode: "major" });
  b.cmd({ type: "setTimeSignature", id: ids(), measureId: m(2), numerator: 3, denominator: 4 });
  b.cmd({ type: "setTimeSignature", id: ids(), measureId: m(4), numerator: 6, denominator: 8 });
  b.cmd({ type: "setTempo", id: ids(), position: { measureId: m(4), offset: ZERO }, bpm: 60, beatUnit: frac(3, 8), text: "Andante" });
  b.cmd({ type: "setClef", id: ids(), staffId: p.parts[0]!.staves[1]!.id, position: { measureId: m(3), offset: frac(1, 4) }, clef: CLEFS.treble });
  b.cmd({ type: "setClef", id: ids(), staffId: p.parts[0]!.staves[1]!.id, position: { measureId: m(4), offset: ZERO }, clef: CLEFS.bass });
  // 오른손
  b.seq(0, 0, 1, 0, [["quarter", ["G4"]], ["quarter", ["F#4"]], ["quarter", ["F4"]], ["quarter", ["F#4"]]]); // F 제자리표 → F# 다시 표시
  b.seq(0, 0, 1, 1, [["eighth", ["G4"]], ["eighth", ["A4"]], ["eighth", ["B4"]], ["eighth", ["C5"]], ["half", ["D5"]]]);
  b.seq(0, 0, 1, 2, [["quarter", ["Bb4"]], ["quarter", ["D5"]], ["quarter", ["F5"]]]);
  b.seq(0, 0, 1, 3, [["quarter", ["Eb5"]], ["quarter", ["E5"]], ["quarter", ["F5"]]]); // E 제자리표
  b.seq(0, 0, 1, 4, [["eighth", ["F5"]], ["eighth", ["D5"]], ["eighth", ["Bb4"]], ["quarter", ["C5"], { dots: 1 }]]);
  b.seq(0, 0, 1, 5, [["quarter", ["Bb4"], { dots: 1 }], ["quarter", "r", { dots: 1 }]]);
  // 왼손
  b.seq(0, 1, 1, 0, [["whole", ["G2", "D3"]]]);
  b.seq(0, 1, 1, 1, [["half", ["G2"]], ["half", ["D3"]]]);
  b.seq(0, 1, 1, 2, [["half", ["Bb2", "F3"]], ["quarter", ["D3"]]]);
  b.seq(0, 1, 1, 3, [["quarter", ["Eb3"]], ["quarter", ["G4"]], ["quarter", ["A4"]]]); // 2박부터 높은음자리표
  b.seq(0, 1, 1, 4, [["eighth", ["Bb2"]], ["eighth", ["F3"]], ["eighth", ["D3"]], ["eighth", ["F2"]], ["eighth", ["C3"]], ["eighth", ["A2"]]]);
  b.seq(0, 1, 1, 5, [["quarter", ["Bb2"], { dots: 1 }], ["quarter", "r", { dots: 1 }]]);
  return b.build();
}

/** 3. 복합 리듬: 점음표, 셋잇단(8분·4분), 16분, 점8분+16분, 마디 넘는 붙임줄, 쉼표. */
export function rhythms(ids: IdGenerator = randomId): Project {
  const p = base("Test 3 · Rhythms", 4, { keyFifths: -1, bpm: 80 }, ids);
  p.parts.push(createPart("violin", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  b.seq(0, 0, 1, 0, [
    ["quarter", ["F4"], { dots: 1 }], ["eighth", ["G4"]],
    ["eighth", ["A4"], { tuplet: T3, group: "t1" }], ["eighth", ["Bb4"], { tuplet: T3, group: "t1" }], ["eighth", ["C5"], { tuplet: T3, group: "t1" }],
    ["16th", ["D5"]], ["16th", ["C5"]], ["16th", ["Bb4"]], ["16th", ["A4"]],
  ]);
  b.seq(0, 0, 1, 1, [
    ["quarter", ["G4"], { tuplet: T3, group: "t2" }], ["quarter", ["A4"], { tuplet: T3, group: "t2" }], ["quarter", ["Bb4"], { tuplet: T3, group: "t2" }],
    ["eighth", ["C5"], { dots: 1 }], ["16th", ["D5"]], ["quarter", ["E5"], { tie: true }],
  ]);
  b.seq(0, 0, 1, 2, [["eighth", ["E5"]], ["eighth", "r"], ["16th", ["F5"]], ["16th", "r"], ["eighth", ["E5"]], ["half", ["C5"]]]);
  b.seq(0, 0, 1, 3, [["half", ["F4"], { dots: 1 }], ["quarter", "r"]]);
  return b.build();
}

/** 4. 실내악: B♭ 클라리넷(이조), 바이올린, 비올라(알토 음자리표), 첼로. 실음 F장조. */
export function chamber(ids: IdGenerator = randomId): Project {
  const p = base("Test 4 · Chamber quartet", 4, { keyFifths: -1, bpm: 72 }, ids);
  for (const inst of ["clarinet-bb", "violin", "viola", "cello"]) p.parts.push(createPart(inst, p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  // 클라리넷은 기보음(실음보다 장2도 위, 기보 G장조)으로 적는다.
  b.seq(0, 0, 1, 0, [["half", ["G4"]], ["quarter", ["A4"]], ["quarter", ["B4"]]]);
  b.seq(0, 0, 1, 1, [["whole", ["C5"]]]);
  b.seq(0, 0, 1, 2, [["quarter", ["D5"]], ["quarter", ["C5"]], ["quarter", ["B4"]], ["quarter", ["A4"]]]);
  b.seq(0, 0, 1, 3, [["whole", ["G4"]]]);
  b.seq(1, 0, 1, 0, [["quarter", ["C5"]], ["quarter", ["A4"]], ["half", ["F5"]]]);
  b.seq(1, 0, 1, 1, [["eighth", ["E5"]], ["eighth", ["F5"]], ["eighth", ["G5"]], ["eighth", ["E5"]], ["half", ["C5"]]]);
  b.seq(1, 0, 1, 2, [["half", ["D5"]], ["half", ["Bb4"]]]);
  b.seq(1, 0, 1, 3, [["whole", ["A4"]]]);
  b.seq(2, 0, 1, 0, [["half", ["A3"]], ["half", ["C4"]]]);
  b.seq(2, 0, 1, 1, [["half", ["G3"]], ["half", ["Bb3"]]]);
  b.seq(2, 0, 1, 2, [["half", ["F3"]], ["half", ["G3"]]]);
  b.seq(2, 0, 1, 3, [["whole", ["F3"]]]);
  b.seq(3, 0, 1, 0, [["whole", ["F2"]]]);
  b.seq(3, 0, 1, 1, [["half", ["C3"]], ["half", ["E2"]]]);
  b.seq(3, 0, 1, 2, [["half", ["Bb2"]], ["half", ["C3"]]]);
  b.seq(3, 0, 1, 3, [["whole", ["F2"]]]);
  return b.build();
}

/** 5. 성능 시험용 대형 피아노 악보: n마디, 마디당 오른손 8분음표 8개 + 왼손 화음 2개. */
export function largePiano(measures = 120, ids: IdGenerator = randomId): Project {
  const p = base(`Test 5 · Large piano (${measures} bars)`, measures, { bpm: 120 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  const scale = ["C5", "D5", "E5", "F5", "G5", "A5", "B5", "C6"];
  for (let i = 0; i < measures; i++) {
    const rot = scale.map((_, k) => scale[(k + i) % 8]!);
    b.seq(0, 0, 1, i, rot.map((x) => ["eighth", [x]] as Item));
    b.seq(0, 1, 1, i, [["half", ["C3", "G3"]], ["half", i % 2 ? ["G2", "D3"] : ["F2", "C3"]]]);
  }
  return b.build();
}

/** 6. 여러 잇단음표와 겹점: 5:4, 6:4, 2:3, 겹점4분, 4분 셋잇단, 4:3, 7:4, 마디를 넘는 붙임줄. */
export function tuplets(ids: IdGenerator = randomId): Project {
  const p = base("Test 6 · Tuplets & double dots", 3, { bpm: 72 }, ids);
  p.parts.push(createPart("violin", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  const r = (actual: number, normal: number): TupletRatio => ({ actual, normal });
  const g = (value: NoteValue, pitches: string[], ratio: TupletRatio, group: string): Item[] =>
    pitches.map((x): Item => [value, [x], { tuplet: ratio, group }]);
  b.seq(0, 0, 1, 0, [
    ...g("16th", ["C5", "D5", "E5", "F5", "G5"], r(5, 4), "q5"),
    ...g("16th", ["A5", "G5", "F5", "E5", "D5", "C5"], r(6, 4), "s6"),
    ...g("eighth", ["B4", "D5"], r(2, 3), "d2"),
    ["eighth", ["G4"]],
  ]);
  b.seq(0, 0, 1, 1, [["quarter", ["A4"], { dots: 2 }], ["16th", ["B4"]], ...g("quarter", ["C5", "D5", "E5"], T3, "t3")]);
  b.seq(0, 0, 1, 2, [
    ...g("eighth", ["F5", "E5", "D5", "C5"], r(4, 3), "f4"),
    ...g("16th", ["B4", "C5", "D5", "E5", "F5", "G5", "A5"], r(7, 4), "h7"),
    ["quarter", ["C5"], { dots: 1 }],
  ]);
  return b.build();
}

/** 7. 여러 성부: 피아노 오른손 성부 1·2(같은 시점 같은 음 포함), 2마디째는 성부 1만. */
export function voices(ids: IdGenerator = randomId): Project {
  const p = base("Test 7 · Voices", 2, { bpm: 90 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  b.seq(0, 0, 1, 0, [["quarter", ["E5"]], ["quarter", ["F5"]], ["half", ["G5"]]]);
  b.seq(0, 0, 2, 0, [["half", ["C5"]], ["quarter", ["D5"]], ["quarter", ["G5"]]]); // 4박째 G5는 성부 1의 2분음표와 같은 음
  b.seq(0, 0, 1, 1, [["whole", ["C5"]]]);
  b.seq(0, 1, 1, 0, [["whole", ["C3", "G3"]]]);
  b.seq(0, 1, 1, 1, [["whole", ["C3"]]]);
  return b.build();
}

/** 8. 표현 기호: 아티큘레이션·장식음·페르마타·이음줄·셈여림·헤어핀·글자·페달·8va, 도돌이표·번호 괄호·Segno·Coda·Fine·D.S. */
export function expressions(ids: IdGenerator = randomId): Project {
  const p = base("Test 8 · Expressions", 6, { bpm: 84 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  b.seq(0, 0, 1, 0, [
    ["quarter", ["C5"], { marks: ["staccato"] }],
    ["quarter", ["D5"], { marks: ["accent"] }],
    ["quarter", ["E5"], { marks: ["tenuto"] }],
    ["quarter", ["F5"], { marks: ["marcato", "staccato"] }],
  ]);
  b.seq(0, 0, 1, 1, ["G5", "F5", "E5", "D5", "C5", "D5", "E5", "F5"].map((x): Item => ["eighth", [x]]));
  b.seq(0, 0, 1, 2, [["half", ["G5"], { marks: ["trill"] }], ["quarter", ["E5"], { marks: ["mordent"] }], ["quarter", ["D5"], { marks: ["turn"] }]]);
  b.seq(0, 0, 1, 3, [["quarter", ["E6"]], ["quarter", ["F6"], { marks: ["inverted-mordent"] }], ["quarter", ["G6"]], ["quarter", ["A6"], { marks: ["staccatissimo"] }]]);
  b.seq(0, 0, 1, 4, [["whole", ["C6"], { marks: ["fermata"] }]]);
  for (let m = 0; m < 5; m++) b.seq(0, 1, 1, m, [["whole", ["C3", "G3"]]]);
  b.mark(0, 0, { kind: "dynamic", position: b.pos(0), value: "p" })
    .mark(0, 0, { kind: "text", position: b.pos(0), text: "dolce", placement: "above" })
    .mark(0, 0, { kind: "slur", voice: 1, start: b.pos(1), end: b.pos(1, 3, 8) })
    .mark(0, 0, { kind: "slur", voice: 1, start: b.pos(1, 1, 2), end: b.pos(1, 7, 8) })
    .mark(0, 0, { kind: "hairpin", start: b.pos(1), end: b.pos(1, 1), type: "crescendo" })
    .mark(0, 0, { kind: "dynamic", position: b.pos(2), value: "f" })
    .mark(0, 0, { kind: "hairpin", start: b.pos(2, 1, 2), end: b.pos(3, 1), type: "diminuendo" })
    .mark(0, 0, { kind: "octave", start: b.pos(3), end: b.pos(3, 1), shift: 8 })
    .mark(0, 0, { kind: "dynamic", position: b.pos(5), value: "pp" })
    .mark(0, 1, { kind: "pedal", start: b.pos(0), end: b.pos(1, 1) })
    .mark(0, 1, { kind: "text", position: b.pos(2), text: "legato", placement: "below" });
  const ms = (m: number, patch: Extract<Command, { type: "setMeasureStructure" }>["patch"]) =>
    b.cmd({ type: "setMeasureStructure", measureId: p.measures[m]!.id, patch });
  ms(0, { repeatStart: true });
  ms(1, { ending: [1], repeatEnd: true });
  ms(2, { ending: [2] });
  ms(3, { segno: true, barline: "double" });
  ms(4, { jump: "fine" });
  ms(5, { coda: true, jump: "ds-al-fine" });
  return b.build();
}

/** 9. 편성: 목관·금관·성악(SATB)·현 13파트, 이조 악기(B♭ 클라리넷·F 호른·B♭ 트럼펫·콘트라베이스), 3마디에서 줄바꿈. */
export function ensemble(ids: IdGenerator = randomId): Project {
  const p = base("Test 9 · Ensemble", 4, { bpm: 80 }, ids);
  const insts = ["flute", "oboe", "clarinet-bb", "horn-f", "trumpet-bb", "soprano", "alto", "tenor", "bass-voice", "violin", "viola", "cello", "contrabass"];
  for (const id of insts) p.parts.push(createPart(id, p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  // 실음 C장조 화음 C-E-G를 각 악기의 "기보음"으로 적는다 (이조 악기는 기보음이 다르다).
  const written: Record<string, string[]> = {
    flute: ["G5", "E5", "C5", "G5"],
    oboe: ["E5", "C5", "G4", "E5"],
    "clarinet-bb": ["D5", "F#4", "D4", "D5"], // 실음 C5 E4 C4 C5
    "horn-f": ["D5", "B4", "G4", "D5"], // 실음 G4 E4 C4 G4
    "trumpet-bb": ["D5", "D5", "A4", "D5"], // 실음 C5 C5 G4 C5
    soprano: ["G5", "E5", "C5", "G5"],
    alto: ["E5", "C5", "G4", "E5"],
    tenor: ["C4", "G3", "E3", "C4"],
    "bass-voice": ["C3", "C3", "C3", "C3"],
    violin: ["G5", "E5", "C5", "G5"],
    viola: ["C4", "G3", "E4", "C4"],
    cello: ["C3", "E3", "G3", "C3"],
    contrabass: ["C3", "C3", "G2", "C3"], // 실음 한 옥타브 아래
  };
  insts.forEach((id, pi) => written[id]!.forEach((x, mi) => b.seq(pi, 0, 1, mi, [["whole", [x]]])));
  b.cmd({ type: "setMeasureStructure", measureId: p.measures[2]!.id, patch: { systemBreak: true } });
  return b.build();
}

/** 11. 타악기: 음높이 없는 타악기 4파트(한 줄 오선·조표 없음) + 팀파니(음높이 있음)와 바이올린, D장조. */
export function percussion(ids: IdGenerator = randomId): Project {
  const p = base("Test 11 · Percussion", 2, { bpm: 100, keyFifths: 2 }, ids);
  for (const id of ["timpani", "snare-drum", "bass-drum", "suspended-cymbal", "triangle", "violin"]) p.parts.push(createPart(id, p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  const q = (x: string): Item => ["quarter", x === "r" ? "r" : [x]];
  const bars: Item[][][] = [
    [[q("D3"), q("A2"), q("D3"), q("r")], [["whole", ["D3"]]]],
    [
      [["eighth", ["E4"]], ["eighth", ["E4"]], q("E4"), ["eighth", ["E4"], { marks: ["accent"] }], ["eighth", ["E4"]], q("E4")],
      [["16th", ["E4"]], ["16th", ["E4"]], ["16th", ["E4"]], ["16th", ["E4"]], q("E4"), ["half", ["E4"], { marks: ["accent"] }]],
    ],
    [[q("E4"), q("r"), q("E4"), q("r")], [q("E4"), q("r"), q("E4"), q("E4")]],
    [[["whole", "r"]], [["whole", ["E4"]]]],
    [[q("r"), q("E4"), q("r"), q("E4")], [["half", ["E4"]], ["half", "r"]]],
    [[q("F#5"), q("A5"), q("D6"), q("A5")], [["whole", ["D5"]]]],
  ];
  bars.forEach((ms, pi) => ms.forEach((items, mi) => b.seq(pi, 0, 1, mi, items)));
  return b.build();
}

/** 10. 밀집(겹침 검사용): 2도·임시표가 겹친 화음, 16분음표마다 셈여림, 글자, 두 성부, 낮은 음 아래 셈여림. */
export function dense(ids: IdGenerator = randomId): Project {
  const p = base("Test 10 · Dense", 2, { bpm: 60 }, ids);
  p.parts.push(createPart("piano", p.measures[0]!.id, ids));
  const b = new Builder(p, ids);
  const sixteen: Item[] = [
    ["16th", ["C#5", "D#5", "E5"]],
    ["16th", ["Bb4", "C5", "Db5"]],
    ["16th", ["F#4", "G#4", "A4"]],
    ["16th", ["Eb4", "F4", "Gb4"]],
  ];
  b.seq(0, 0, 1, 0, [...sixteen, ...sixteen, ...sixteen, ...sixteen]);
  b.seq(0, 0, 2, 0, [["half", ["C4", "D4"]], ["half", ["B3", "C#4"]]]);
  b.seq(0, 1, 1, 0, [["eighth", ["C2", "D#2"]], ["eighth", ["E2", "F#2"]], ["eighth", ["Gb2", "Ab2"]], ["eighth", ["C2"]], ["half", ["A1", "B1", "C#2"]]]);
  b.seq(0, 0, 1, 1, [["whole", ["B#4", "C#5", "Dbb5", "E##5"]]]);
  b.seq(0, 1, 1, 1, [["whole", ["C2"]]]);
  const dyn = ["ppp", "fff", "sfz", "mp", "rfz", "fp", "mf", "pp"] as const;
  for (let k = 0; k < 16; k++)
    b.mark(0, 0, { kind: "dynamic", position: b.pos(0, k, 16), value: dyn[k % dyn.length]! });
  for (let k = 0; k < 8; k++) b.mark(0, 1, { kind: "dynamic", position: b.pos(0, k, 8), value: dyn[(k + 3) % dyn.length]! });
  b.mark(0, 0, { kind: "text", position: b.pos(0), text: "molto espressivo e cantabile", placement: "above" })
    .mark(0, 0, { kind: "text", position: b.pos(0, 1, 4), text: "sotto voce", placement: "above" })
    .mark(0, 1, { kind: "text", position: b.pos(0, 1, 2), text: "pesante", placement: "below" });
  return b.build();
}

export const TEST_SCORES = {
  piano8: pianoEight,
  keyTime: keyTimeChanges,
  rhythms,
  chamber,
  tuplets,
  voices,
  expressions,
  ensemble,
  dense,
  percussion,
} as const;
