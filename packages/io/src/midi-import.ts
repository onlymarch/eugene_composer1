import * as tonejs from "@tonejs/midi";
import type { Midi as MidiFile } from "@tonejs/midi";
import {
  add,
  baseLength,
  CLEFS,
  type Clef,
  cmp,
  createPart,
  type Duration,
  durationLength,
  type Fraction,
  frac,
  type Id,
  type IdGenerator,
  INSTRUMENTS,
  type Instrument,
  type InstrumentSpec,
  type Measure,
  mul,
  type NoteValue,
  type Part,
  type Pitch,
  type Project,
  randomId,
  sub,
  type TempoEvent,
  transposePitch,
  validateProject,
  type VoiceEvent,
  ZERO,
} from "@composer-ai/score-model";
import { findInstrumentByName } from "./instrument-lookup.js";
import type { ImportReport, LossItem } from "./musicxml-import.js";

// @tonejs/midi는 CommonJS다. 순수 Node(ESM)에서는 default 아래에, 번들러에서는 바로 아래에 Midi가 있다.
const { Midi } = (tonejs as unknown as { default?: typeof tonejs }).default ?? tonejs;

/**
 * 표준 MIDI 파일 → Score Model 가져오기 (M4).
 *
 * MIDI에는 박·음표 종류·성부·철자가 없으므로 다음 규칙으로 악보를 만든다.
 *  1) 박 정렬(양자화): 시작·끝을 16분음표 격자에 맞춘다. 박자 분모가 2·4인 곡에서는 4분음표 한 박마다
 *     셋잇단 8분음표 격자(1/12)의 오차가 16분 격자 오차의 절반 미만이면 그 박을 셋잇단음표로 읽는다.
 *  2) 화음 묶기: 한 오선 안에서 음이 시작·끝나는 모든 시점(과 마디선·셋잇단 박 경계)에서 시간을 자르고,
 *     조각마다 울리는 음을 하나의 화음(없으면 쉼표)으로 만든다. 조각을 넘어 이어지는 음은 붙임줄로 잇는다.
 *     성부는 나누지 않는다(오선당 성부 1). 음높이·시작·길이는 양자화 결과 그대로 보존된다.
 *  3) 손 나누기: 오선이 둘인 악기(피아노·하프)는 가운데 도(MIDI 60) 미만을 아래 오선에 둔다.
 *  4) 철자: 조표 방향(♯ 조는 올림, ♭ 조는 내림)으로 적고, 이조 악기는 실음에서 기보음으로 옮긴다.
 *  5) 채널 10(타악기)은 카탈로그의 음높이 없는 타악기(키 번호 일치)별 파트로 나눈다. 맞는 악기가 없는 키는 손실로 보고한다.
 */

export class MidiImportError extends Error {}

/** MIDI 조표 메타(sf: -7~7)를 @tonejs/midi가 바꾼 조 이름. 위치 - 7 = 5도권 값. */
const KEY_NAMES = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];

export interface MidiImportOptions {
  ids?: IdGenerator;
  /** 손 나누기 기준 (이 MIDI 번호 미만은 아래 오선). 기본 60. */
  splitPoint?: number;
}

const GRID16 = frac(1, 16);
const GRID12 = frac(1, 12);

/** 조표 방향에 맞춘 철자 (♯ 조·C장조는 올림, ♭ 조는 내림). */
function spell(midi: number, fifths: number): Pitch {
  const SHARP: [Pitch["step"], number][] = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
  const FLAT: [Pitch["step"], number][] = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
  const pc = ((midi % 12) + 12) % 12;
  const [step, alter] = (fifths < 0 ? FLAT : SHARP)[pc]!;
  return { step, alter, octave: Math.floor(midi / 12) - 1 };
}

/**
 * 마디 안 [start, end) 구간을 음표 길이들로 나눈다. 큰 음표부터, 시작 위치가 그 음표 길이의 배수(점음표는 절반의 배수)일 때만 쓴다.
 * 16분 격자 위의 구간이면 항상 나뉜다.
 */
function decompose(start: Fraction, end: Fraction): { offset: Fraction; duration: Duration }[] {
  const out: { offset: Fraction; duration: Duration }[] = [];
  let o = start;
  const isMultiple = (x: Fraction, unit: Fraction) => {
    const q = mul(x, frac(unit.d, unit.n));
    return q.d === 1;
  };
  while (cmp(o, end) < 0) {
    const rest = sub(end, o);
    let picked: Duration | null = null;
    for (const v of ["whole", "half", "quarter", "eighth", "16th", "32nd", "64th"] as NoteValue[]) {
      const b = baseLength(v);
      const dotted: Duration = { value: v, dots: 1 };
      const dl = durationLength(dotted);
      if (cmp(dl, rest) <= 0 && isMultiple(o, frac(b.n, b.d * 2)) && v !== "64th") {
        picked = dotted;
        break;
      }
      if (cmp(b, rest) <= 0 && isMultiple(o, b)) {
        picked = { value: v, dots: 0 };
        break;
      }
    }
    if (!picked) picked = { value: "64th", dots: 0 }; // 격자 밖 값(일어나지 않아야 함)
    out.push({ offset: o, duration: picked });
    o = add(o, durationLength(picked));
  }
  return out;
}

interface QNote {
  midi: number;
  start: Fraction;
  end: Fraction;
}

export function importMidi(bytes: Uint8Array, opts: MidiImportOptions = {}): { project: Project; report: ImportReport } {
  const ids = opts.ids ?? randomId;
  const splitPoint = opts.splitPoint ?? 60;
  let midi: MidiFile;
  try {
    midi = new Midi(bytes);
  } catch (e) {
    throw new MidiImportError(`MIDI 파일을 읽을 수 없습니다: ${(e as Error).message}`);
  }
  const ppq = midi.header.ppq;
  const toWhole = (ticks: number) => frac(Math.round(ticks), 4 * ppq);
  const notesOut: string[] = [];
  const loss = new Map<string, number>();
  const lose = (k: string, n = 1) => loss.set(k, (loss.get(k) ?? 0) + n);

  // ── 박자표 → 마디 시작 위치 ──
  const tsRaw = [...midi.header.timeSignatures].sort((a, b) => a.ticks - b.ticks);
  const tsList = tsRaw.length ? tsRaw.map((t) => ({ at: toWhole(t.ticks), n: t.timeSignature[0]!, d: t.timeSignature[1]! })) : [{ at: ZERO, n: 4, d: 4 }];
  if (cmp(tsList[0]!.at, ZERO) !== 0) tsList.unshift({ at: ZERO, n: 4, d: 4 });
  if (!tsRaw.length) notesOut.push("박자표가 없어 4/4로 두었습니다.");

  const tracks = midi.tracks.filter((t) => t.notes.length > 0);
  if (!tracks.length) throw new MidiImportError("음표가 있는 트랙이 없습니다.");
  const lastTick = Math.max(...tracks.flatMap((t) => t.notes.map((n) => n.ticks + n.durationTicks)));
  const lastWhole = toWhole(lastTick);

  const measureStarts: Fraction[] = [];
  const measureSig: { n: number; d: number }[] = [];
  {
    let pos = ZERO;
    let ti = 0;
    while (cmp(pos, lastWhole) < 0 || measureStarts.length === 0) {
      while (ti + 1 < tsList.length && cmp(tsList[ti + 1]!.at, pos) <= 0) {
        if (cmp(tsList[ti + 1]!.at, pos) < 0) notesOut.push("마디 중간의 박자표 변경을 다음 마디선으로 옮겼습니다.");
        ti++;
      }
      const ts = tsList[ti]!;
      measureStarts.push(pos);
      measureSig.push({ n: ts.n, d: ts.d });
      pos = add(pos, frac(ts.n, ts.d));
      if (measureStarts.length > 5000) throw new MidiImportError("마디가 너무 많습니다 (5000 초과).");
    }
    measureStarts.push(pos); // 끝
  }
  const measureCount = measureStarts.length - 1;
  const measureAt = (x: Fraction) => {
    let lo = 0;
    let hi = measureCount - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cmp(measureStarts[mid]!, x) <= 0) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // ── 박마다 격자 결정 (모든 트랙의 시점으로 한 번에: 파트끼리 같은 박은 같은 격자) ──
  const tripletBeats = new Set<string>(); // "마디:박"
  const beatKey = (x: Fraction): string | null => {
    const mi = measureAt(x);
    const sig = measureSig[mi]!;
    if (sig.d !== 4 && sig.d !== 2) return null;
    const rel = sub(x, measureStarts[mi]!);
    const q = mul(rel, frac(4));
    return `${mi}:${Math.floor(q.n / q.d)}`;
  };
  {
    const err = new Map<string, { e16: number; e12: number; off8: boolean }>();
    for (const t of tracks)
      for (const n of t.notes)
        for (const tick of [n.ticks, n.ticks + n.durationTicks]) {
          const x = toWhole(tick);
          const k = beatKey(x);
          if (!k) continue;
          const v = tick / (4 * ppq);
          const e = err.get(k) ?? err.set(k, { e16: 0, e12: 0, off8: false }).get(k)!;
          e.e16 += Math.abs(v - Math.round(v * 16) / 16);
          e.e12 += Math.abs(v - Math.round(v * 12) / 12);
          const r12 = Math.round(v * 12);
          if (r12 % 3 !== 0 && Math.abs(v - r12 / 12) < 1 / 96) e.off8 = true;
        }
    for (const [k, e] of err) if (e.off8 && e.e12 < e.e16 * 0.5) tripletBeats.add(k);
  }
  const quantize = (tick: number): Fraction => {
    const x = toWhole(tick);
    const k = beatKey(x);
    const g = k && tripletBeats.has(k) ? GRID12 : GRID16;
    const q = mul(x, frac(g.d, g.n));
    const r = Math.round(q.n / q.d);
    return mul(frac(r), g);
  };
  let moved = 0;
  let maxShiftTicks = 0;
  const qnotes = (ns: { midi: number; ticks: number; durationTicks: number }[]): QNote[] =>
    ns.map((n) => {
      const start = quantize(n.ticks);
      let end = quantize(n.ticks + n.durationTicks);
      if (cmp(end, start) <= 0) {
        const k = beatKey(start);
        end = add(start, k && tripletBeats.has(k) ? GRID12 : GRID16);
      }
      const shift = Math.abs(n.ticks - (start.n / start.d) * 4 * ppq);
      if (shift > 0.5) moved++;
      maxShiftTicks = Math.max(maxShiftTicks, shift);
      return { midi: n.midi, start, end };
    });

  // ── 시간축 ──
  const measures: Measure[] = Array.from({ length: measureCount }, () => ({ id: ids() }));
  const timeSignatures: Project["timeline"]["timeSignatures"] = [];
  measureSig.slice(0, measureCount).forEach((s, i) => {
    const prev = measureSig[i - 1];
    if (i === 0 || prev!.n !== s.n || prev!.d !== s.d) timeSignatures.push({ id: ids(), measureId: measures[i]!.id, numerator: s.n, denominator: s.d });
  });
  const keySignatures: Project["timeline"]["keySignatures"] = [];
  for (const k of [...midi.header.keySignatures].sort((a, b) => a.ticks - b.ticks)) {
    const fifths = KEY_NAMES.indexOf(k.key) - 7;
    if (fifths < -7 || fifths > 7) continue;
    const mi = measureAt(toWhole(k.ticks));
    const mid = measures[mi]!.id;
    const ev = { id: ids(), measureId: mid, fifths, mode: k.scale === "minor" ? ("minor" as const) : ("major" as const) };
    const same = keySignatures.findIndex((x) => x.measureId === mid);
    if (same >= 0) keySignatures[same] = ev;
    else keySignatures.push(ev);
  }
  if (!keySignatures.some((k) => k.measureId === measures[0]!.id)) keySignatures.unshift({ id: ids(), measureId: measures[0]!.id, fifths: 0, mode: "major" });
  const tempos: TempoEvent[] = [];
  for (const t of [...midi.header.tempos].sort((a, b) => a.ticks - b.ticks)) {
    const x = quantize(t.ticks);
    const mi = measureAt(x);
    const pos = { measureId: measures[mi]!.id, offset: sub(x, measureStarts[mi]!) };
    const bpm = Math.round(t.bpm * 100) / 100;
    const same = tempos.findIndex((e) => e.position.measureId === pos.measureId && cmp(e.position.offset, pos.offset) === 0);
    const ev: TempoEvent = { id: ids(), position: pos, bpm, beatUnit: frac(1, 4) };
    if (same >= 0) tempos[same] = ev;
    else tempos.push(ev);
  }
  if (!tempos.some((t) => t.position.measureId === measures[0]!.id && cmp(t.position.offset, ZERO) === 0))
    tempos.unshift({ id: ids(), position: { measureId: measures[0]!.id, offset: ZERO }, bpm: 120, beatUnit: frac(1, 4) });
  const keyAt = (mi: number) => {
    let f = 0;
    for (const k of keySignatures) {
      const i = measures.findIndex((m) => m.id === k.measureId);
      if (i <= mi) f = k.fifths;
    }
    return f;
  };

  // ── 파트 ──
  const parts: Part[] = [];
  const percByKey = new Map<number, InstrumentSpec>();
  for (const spec of Object.values(INSTRUMENTS)) if (spec.unpitched) percByKey.set(spec.unpitched.midiKey, spec);

  const makePart = (spec: InstrumentSpec | null, name: string, program: number, sounding: QNote[]): Part => {
    let part: Part;
    if (spec) {
      part = createPart(spec.id, measures[0]!.id, ids);
      if (name && name.toLowerCase() !== spec.name.toLowerCase()) part.name = name;
    } else {
      const lowAvg = sounding.length ? sounding.reduce((a, n) => a + n.midi, 0) / sounding.length < splitPoint : false;
      const clef: Clef = lowAvg ? CLEFS.bass : CLEFS.treble;
      const instrument: Instrument = { id: "imported", name: name || `Program ${program + 1}`, transposition: { diatonic: 0, chromatic: 0 }, midiProgram: program };
      part = {
        id: ids(),
        name: instrument.name,
        abbreviation: "",
        instrument,
        staves: [{ id: ids(), clefs: [{ id: ids(), position: { measureId: measures[0]!.id, offset: ZERO }, clef }], voices: [{ id: ids(), number: 1, events: [] }] }],
      };
      notesOut.push(`'${instrument.name}' 트랙의 악기를 카탈로그에서 찾지 못해 일반 악기로 가져왔습니다.`);
    }
    return part;
  };
  /** 오선별 음을 정해 이벤트를 만든다. byStaff가 없으면 기준 음높이(splitPoint)로 나눈다. */
  const fill = (part: Part, sounding: QNote[], byStaff?: QNote[][]): Part => {
    const staffNotes: QNote[][] = byStaff ?? part.staves.map(() => []);
    if (!byStaff) for (const n of sounding) staffNotes[part.staves.length > 1 && n.midi < splitPoint ? 1 : 0]!.push(n);
    part.staves.forEach((st, si) => {
      st.voices[0]!.events = buildEvents(staffNotes[si]!, part.instrument);
    });
    return part;
  };

  // 타악기(채널 10)는 트랙이 여러 개여도 키별로 한 파트가 되게 모아서 처리한다.
  const drums = tracks.filter((t) => t.channel === 9).flatMap((t) => t.notes);
  let drumsDone = false;
  for (let i = 0; i < tracks.length; i++) {
    const t = tracks[i]!;
    const program = t.instrument.number;
    if (t.channel === 9) {
      if (drumsDone) continue;
      drumsDone = true;
      const byKey = new Map<number, typeof drums>();
      for (const n of drums) (byKey.get(n.midi) ?? byKey.set(n.midi, []).get(n.midi)!).push(n);
      // 파트 순서는 트랙 순서를 따른다 (한 트랙 안의 키는 번호 순).
      const keys = new Set(tracks.filter((x) => x.channel === 9).flatMap((x) => [...new Set(x.notes.map((n) => n.midi))].sort((a, b) => a - b)));
      for (const key of keys) {
        const ns = byKey.get(key)!;
        const spec = percByKey.get(key);
        if (!spec) {
          lose(`타악기 키 ${key}(카탈로그에 없는 소리)`, ns.length);
          continue;
        }
        const qs = qnotes(ns);
        parts.push(fill(makePart(spec, "", program, qs), qs));
      }
      continue;
    }
    // 이름이 없고 음색이 같은 악기가 여럿이면(합창 성부) 평균 음높이에 음역 가운데가 가장 가까운 것을 고른다.
    const mean = t.notes.reduce((a, n) => a + n.midi, 0) / t.notes.length;
    const distance = (s: InstrumentSpec) => (s.range ? Math.abs((s.range.lowest + s.range.highest) / 2 - mean) : 0);
    const sameProgram = Object.values(INSTRUMENTS).filter((s) => !s.unpitched && s.midiProgram === program);
    const unused = sameProgram.filter((s) => !parts.some((p) => p.instrument.id === s.id));
    const found = findInstrumentByName(t.name) ?? (unused.length ? unused : sameProgram).sort((a, b) => distance(a) - distance(b))[0] ?? null;
    const spec = found && !found.unpitched ? found : null;
    // 대보표 악기는 같은 채널·음색·이름의 이웃한 트랙 두 개가 오른손·왼손인 경우가 많다 (MuseScore가 그렇게 쓴다).
    const next = tracks[i + 1];
    const pair = spec?.defaultClefs.length === 2 && next && next.channel === t.channel && next.instrument.number === program && next.name === t.name;
    const group = pair ? [t, next] : [t];
    const staffNotes = group.map((x) => qnotes(x.notes));
    const all = staffNotes.flat();
    parts.push(fill(makePart(spec, t.name.trim(), program, all), all, pair ? staffNotes : undefined));
    if (pair) {
      i++;
      notesOut.push("같은 채널의 트랙 2개를 대보표의 위·아래 오선으로 읽었습니다.");
    }
    // 표현 정보 손실 기록
    for (const x of group) {
      const cc = Object.entries(x.controlChanges).reduce((a, [, v]) => a + v.length, 0);
      if (cc) lose("조절 신호(control change: 페달·음량 등)", cc);
      if (x.pitchBends.length) lose("피치 벤드", x.pitchBends.length);
    }
  }
  if (!parts.length) throw new MidiImportError("가져올 수 있는 음이 없습니다.");
  const velocities = new Set(tracks.flatMap((t) => t.notes.map((n) => Math.round(n.velocity * 127))));
  if (velocities.size > 1) lose("음 세기(velocity) 차이 — 셈여림으로 바꾸지 않음", 1);
  if (moved) notesOut.push(`박 정렬로 시작 위치를 옮긴 음 ${moved}개 (최대 ${Math.round(maxShiftTicks)}틱, 4분음표 = ${ppq}틱).`);
  if (tripletBeats.size) notesOut.push(`셋잇단음표로 읽은 박 ${tripletBeats.size}개.`);
  notesOut.push("성부는 나누지 않았습니다: 오선마다 한 성부에 화음과 붙임줄로 적었습니다.");

  const now = new Date().toISOString();
  const project: Project = {
    id: ids(),
    title: midi.header.name?.trim() || "Imported MIDI",
    composer: "",
    mode: "classical",
    skillLevel: "intermediate",
    revision: 0,
    createdAt: now,
    updatedAt: now,
    measures,
    timeline: { timeSignatures, keySignatures, tempos },
    parts,
  };
  const lost: LossItem[] = [...loss].map(([element, count]) => ({ element, count, measures: [] }));
  return { project, report: { lost, notes: notesOut, issues: validateProject(project) } };

  /** 한 오선의 음들 → 성부 1 이벤트 (화음 묶기·붙임줄·마디선·셋잇단 박). */
  function buildEvents(ns: QNote[], instrument: Instrument): VoiceEvent[] {
    const cuts = new Set<string>();
    const pts: Fraction[] = [];
    const addCut = (x: Fraction) => {
      const k = `${x.n}/${x.d}`;
      if (!cuts.has(k)) {
        cuts.add(k);
        pts.push(x);
      }
    };
    for (let i = 0; i <= measureCount; i++) addCut(measureStarts[i]!);
    // 셋잇단 박은 이 오선에 그 박 안쪽 시점이 있을 때만 셋잇단으로 적는다 (없으면 보통 박).
    const localTriplet = new Set<string>();
    for (const k of tripletBeats) {
      const [mi, beat] = k.split(":").map(Number) as [number, number];
      const s = add(measureStarts[mi]!, frac(beat, 4));
      const e = add(s, frac(1, 4));
      const inside = (x: Fraction) => cmp(x, s) > 0 && cmp(x, e) < 0;
      if (!ns.some((n) => inside(n.start) || inside(n.end))) continue;
      localTriplet.add(k);
      addCut(s);
      addCut(e);
    }
    for (const n of ns) {
      addCut(n.start);
      addCut(n.end);
    }
    pts.sort(cmp);
    const events: VoiceEvent[] = [];
    const tupletGroup = new Map<string, Id>();
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!;
      const b = pts[i + 1]!;
      if (cmp(a, measureStarts[measureCount]!) >= 0) break;
      const mi = measureAt(a);
      const mId = measures[mi]!.id;
      const mStart = measureStarts[mi]!;
      // 같은 음높이가 겹치면 하나로 (뒤 음이 앞 음을 끊는다)
      const sounding = new Map<number, QNote>();
      for (const n of ns) if (cmp(n.start, a) <= 0 && cmp(n.end, a) > 0) sounding.set(n.midi, n);
      const fifths = keyAt(mi);
      const pitchOf = (m: number): Pitch => {
        if (instrument.unpitched) return { step: instrument.unpitched.display.step, alter: 0, octave: instrument.unpitched.display.octave };
        const concert = spell(m, fifths);
        const tr = instrument.transposition;
        return tr.chromatic || tr.diatonic ? transposePitch(concert, { diatonic: -tr.diatonic, chromatic: -tr.chromatic }) : concert;
      };
      const mk = (offset: Fraction, duration: Duration, last: boolean, tuplet?: Id): VoiceEvent => {
        const base = { id: ids(), position: { measureId: mId, offset }, duration, ...(tuplet ? { tupletGroupId: tuplet } : {}) };
        if (!sounding.size) return { ...base, kind: "rest" };
        const notes = [...sounding.values()]
          .sort((x, y) => x.midi - y.midi)
          .map((n) => ({ id: ids(), pitch: pitchOf(n.midi), ...(!last || cmp(n.end, b) > 0 ? { tieToNext: true } : {}) }));
        // 타악기는 모두 같은 표시 음이므로 하나만
        return { ...base, kind: "chord", notes: instrument.unpitched ? notes.slice(0, 1) : notes };
      };
      const bk = beatKey(a);
      if (bk && localTriplet.has(bk)) {
        // 셋잇단 박: 길이 1/12 → 8분 셋잇단, 2/12 → 4분 셋잇단, 3/12 → 4분음표
        const k = mul(sub(b, a), frac(12));
        const slots = k.n / k.d;
        let g = tupletGroup.get(bk);
        if (slots === 3) {
          events.push(mk(sub(a, mStart), { value: "quarter", dots: 0 }, true));
          continue;
        }
        if (!g) tupletGroup.set(bk, (g = ids()));
        const value: NoteValue = slots === 1 ? "eighth" : "quarter";
        events.push(mk(sub(a, mStart), { value, dots: 0, tuplet: { actual: 3, normal: 2 } }, true, g));
        continue;
      }
      const pieces = decompose(sub(a, mStart), sub(b, mStart));
      pieces.forEach((p, pi) => events.push(mk(p.offset, p.duration, pi === pieces.length - 1)));
    }
    // 연속한 쉼표를 마디 단위로 정리: 마디 전체가 쉼표면 비운다(온마디 쉼표)
    const byMeasure = new Map<Id, VoiceEvent[]>();
    for (const e of events) (byMeasure.get(e.position.measureId) ?? byMeasure.set(e.position.measureId, []).get(e.position.measureId)!).push(e);
    return [...byMeasure.values()].flatMap((es) => (es.every((e) => e.kind === "rest") ? [] : es));
  }
}

/** MIDI 파일인지 (MThd로 시작). */
export const isMidi = (b: Uint8Array) => b.length >= 4 && b[0] === 0x4d && b[1] === 0x54 && b[2] === 0x68 && b[3] === 0x64;
