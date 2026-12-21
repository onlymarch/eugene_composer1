import {
  accidentalsForMeasure,
  add,
  beamGroups,
  beatGroupLength,
  buildTimeline,
  type ChordEvent,
  type Clef,
  CLEFS,
  cmp,
  DYNAMICS,
  type DynamicValue,
  durationLength,
  type Duration,
  type EventMark,
  type Fraction,
  frac,
  type Id,
  type IdGenerator,
  INSTRUMENTS,
  type Instrument,
  intervalFifths,
  type Issue,
  type Jump,
  JUMP_TEXT,
  type Measure,
  NOTE_VALUES,
  type NoteValue,
  type Part,
  type Pitch,
  type Position,
  type Project,
  randomId,
  type Staff,
  type StaffMark,
  type Step,
  sub,
  type TempoEvent,
  validateProject,
  type Voice,
  type VoiceEvent,
  ZERO,
} from "@composer-ai/score-model";

/**
 * MusicXML(score-partwise) → Score Model 가져오기 (M4).
 *
 * 입력은 DOM 문서다. 브라우저는 DOMParser, 시험은 @xmldom/xmldom으로 만든다(요소 탐색은 childNodes만 쓴다).
 * 해석 범위는 우리 내보내기(musicxml.ts)가 쓰는 요소 전체다. 그 밖의 요소는 버리되 **손실 보고서**에
 * 요소 경로·개수·마디 번호를 남긴다. 자동으로 다시 계산되는 표시 요소(기둥 방향·꺾쇠·마디 번호 등)는 보고하지 않는다.
 */

export interface LossItem {
  /** 버린 요소 경로 (예: "note/lyric", "direction-type/rehearsal"). */
  element: string;
  count: number;
  /** 처음 나온 마디 번호들 (최대 10개, MusicXML number 속성 기준). */
  measures: string[];
}

export interface ImportReport {
  lost: LossItem[];
  /** 해석하면서 바꾸거나 추정한 내용. */
  notes: string[];
  /** 가져온 악보의 모델 검증 결과. */
  issues: Issue[];
}

export interface ImportResult {
  project: Project;
  report: ImportReport;
}

export class MusicXMLImportError extends Error {}

// ───────────── DOM 도우미 (xmldom 호환: childNodes만 쓴다) ─────────────

type El = Element;
const kids = (e: El | undefined, name?: string): El[] => {
  if (!e) return [];
  const out: El[] = [];
  for (let i = 0; i < e.childNodes.length; i++) {
    const n = e.childNodes[i]!;
    if (n.nodeType === 1 && (!name || n.nodeName === name)) out.push(n as El);
  }
  return out;
};
const kid = (e: El | undefined, name: string): El | undefined => kids(e, name)[0];
const text = (e: El | undefined, name?: string): string | undefined => {
  const t = name ? kid(e, name) : e;
  const s = t?.textContent?.trim();
  return s === undefined || s === "" ? undefined : s;
};
const int = (e: El | undefined, name: string): number | undefined => {
  const s = text(e, name);
  if (s === undefined) return undefined;
  const v = Number(s);
  return Number.isFinite(v) ? v : undefined;
};
const attr = (e: El | undefined, name: string): string | undefined => {
  const v = e?.getAttribute(name);
  return v === null || v === undefined || v === "" ? undefined : v;
};

const TYPE_VALUE: Record<string, NoteValue> = {
  breve: "breve",
  whole: "whole",
  half: "half",
  quarter: "quarter",
  eighth: "eighth",
  "16th": "16th",
  "32nd": "32nd",
  "64th": "64th",
  "128th": "128th",
};
const ARTIC_MARK: Record<string, EventMark> = {
  staccato: "staccato",
  staccatissimo: "staccatissimo",
  accent: "accent",
  tenuto: "tenuto",
  "strong-accent": "marcato",
};
const ORNAMENT_MARK: Record<string, EventMark> = {
  "trill-mark": "trill",
  mordent: "mordent",
  "inverted-mordent": "inverted-mordent",
  turn: "turn",
};
const BAR_STYLE_IN: Record<string, Measure["barline"]> = {
  regular: "regular",
  "light-light": "double",
  "light-heavy": "final",
  dashed: "dashed",
  heavy: "heavy",
};
const JUMP_BY_TEXT = new Map<string, Jump>(Object.entries(JUMP_TEXT).map(([k, v]) => [v.toLowerCase(), k as Jump]));

/** 다시 계산되거나 표시 전용이라 보고하지 않는 요소. */
const SILENT = new Set([
  "stem", "notehead-text", "instrument", "footnote", "level", "default-x", "part-group", "measure-numbering",
  "tied", "accidental", "beam", "print", "staff-details", "barline", "dynamics-placement",
]);

interface PartInfo {
  name: string;
  abbreviation: string;
  instrumentName?: string;
  midiProgram?: number;
  midiUnpitched?: number;
}

/** 빔 1단계 상태 (자동 빔과 비교해 수동 빔을 복원한다). */
type Beam1 = "begin" | "continue" | "end" | undefined;

export function importMusicXML(doc: Document, ids: IdGenerator = randomId): ImportResult {
  const root = doc.documentElement;
  if (!root) throw new MusicXMLImportError("빈 문서입니다.");
  if (root.nodeName === "score-timewise")
    throw new MusicXMLImportError("score-timewise 형식은 아직 지원하지 않습니다. score-partwise로 저장한 파일을 쓰세요.");
  if (root.nodeName !== "score-partwise") throw new MusicXMLImportError(`MusicXML 악보가 아닙니다 (루트 요소: ${root.nodeName}).`);

  // ── 손실 기록 ──
  const loss = new Map<string, { count: number; measures: string[] }>();
  let measureLabel = "";
  const lose = (path: string) => {
    const x = loss.get(path) ?? loss.set(path, { count: 0, measures: [] }).get(path)!;
    x.count++;
    if (measureLabel && x.measures.length < 10 && !x.measures.includes(measureLabel)) x.measures.push(measureLabel);
  };
  const unknown = (e: El, known: ReadonlySet<string>, prefix: string) => {
    for (const c of kids(e)) if (!known.has(c.nodeName) && !SILENT.has(c.nodeName)) lose(`${prefix}/${c.nodeName}`);
  };
  const notes: string[] = [];

  // ── 머리 정보 ──
  const title = text(kid(root, "work"), "work-title") ?? text(root, "movement-title") ?? "Untitled";
  const composer = kids(kid(root, "identification"), "creator").find((c) => attr(c, "type") === "composer")?.textContent?.trim() ?? "";
  unknown(root, new Set(["work", "movement-title", "movement-number", "identification", "part-list", "part", "defaults", "credit"]), "score");

  const infos = new Map<string, PartInfo>();
  for (const sp of kids(kid(root, "part-list"), "score-part")) {
    const id = attr(sp, "id");
    if (!id) continue;
    const mi = kid(sp, "midi-instrument");
    const prog = int(mi, "midi-program");
    const unp = int(mi, "midi-unpitched");
    infos.set(id, {
      name: text(sp, "part-name") ?? "",
      abbreviation: text(sp, "part-abbreviation") ?? "",
      instrumentName: text(kid(sp, "score-instrument"), "instrument-name"),
      ...(prog !== undefined ? { midiProgram: prog - 1 } : {}),
      ...(unp !== undefined ? { midiUnpitched: unp - 1 } : {}),
    });
  }

  const partEls = kids(root, "part");
  if (!partEls.length) throw new MusicXMLImportError("파트가 없습니다.");
  const firstMeasures = kids(partEls[0], "measure");
  if (!firstMeasures.length) throw new MusicXMLImportError("마디가 없습니다.");

  const measures: Measure[] = firstMeasures.map(() => ({ id: ids() }));
  const measureNumbers = firstMeasures.map((m, i) => attr(m, "number") ?? String(i + 1));
  const timeSignatures: Project["timeline"]["timeSignatures"] = [];
  const keySignatures: Project["timeline"]["keySignatures"] = [];
  const tempos: TempoEvent[] = [];
  const parts: Part[] = [];
  /** 각 마디에서 첫 파트가 실제로 차지한 길이 (못갖춘마디 판단). */
  const contentLength: Fraction[] = measures.map(() => ZERO);
  /** 조표의 기준 파트: 음높이 있는 첫 파트 (타악기 파트는 조표 0이라 기준이 될 수 없다). */
  let keySourceDone = false;

  // 수동 빔·친절 임시표 복원용 기록
  const beam1 = new Map<Id, Beam1>();
  const xmlAccidental = new Set<Id>();

  partEls.forEach((partEl, pi) => {
    const pid = attr(partEl, "id") ?? `P${pi + 1}`;
    const info = infos.get(pid) ?? { name: `Part ${pi + 1}`, abbreviation: "" };
    const mEls = kids(partEl, "measure");
    if (mEls.length > measures.length) {
      notes.push(`${info.name || pid}: 첫 파트보다 마디가 ${mEls.length - measures.length}개 많아 뒤쪽을 버렸습니다.`);
    }

    // 첫 마디 속성으로 오선 수·이조를 먼저 읽는다 (악기 결정에 필요).
    const attrs0 = kids(mEls[0], "attributes");
    const staffCount = Math.max(1, ...attrs0.map((a) => int(a, "staves") ?? 1));
    const tr = attrs0.map((a) => kid(a, "transpose")).find(Boolean);
    const transposition = { diatonic: int(tr, "diatonic") ?? 0, chromatic: (int(tr, "chromatic") ?? 0) + 12 * (int(tr, "octave-change") ?? 0) };
    const instrument = resolveInstrument(info, transposition);
    const isKeySource = !keySourceDone && !instrument.unpitched;
    if (isKeySource) keySourceDone = true;

    const staves: Staff[] = Array.from({ length: staffCount }, () => ({ id: ids(), clefs: [], voices: [], marks: [] }));
    const part: Part = { id: ids(), name: info.name, abbreviation: info.abbreviation, instrument, staves };

    // 성부: 오선별 MusicXML voice 문자열 → 1~4
    const voiceMaps = staves.map(() => new Map<string, number>());
    const voiceOf = (staffIdx: number, xmlVoice: string | undefined): Voice => {
      const map = voiceMaps[staffIdx]!;
      const key = xmlVoice ?? "1";
      let n = map.get(key);
      if (n === undefined) {
        const v = Number(key);
        const local = v - staffIdx * 4;
        n = Number.isInteger(local) && local >= 1 && local <= 4 && ![...map.values()].includes(local) ? local : map.size + 1;
        if (n > 4) {
          lose("note/voice(5번째 이상 성부)");
          n = 4;
        }
        map.set(key, n);
      }
      const st = staves[staffIdx]!;
      let voice = st.voices.find((x) => x.number === n);
      if (!voice) {
        voice = { id: ids(), number: n, events: [] };
        st.voices.push(voice);
      }
      return voice;
    };

    /** 진행 중 범위 기호 찾기: 같은 오선 우선, 없으면 같은 번호의 다른 오선. 결과 = [키, 값, 시작 오선]. */
    function findOpen<T>(m: Map<string, T>, si: number, num: string): [string, T, number] | undefined {
      const own = m.get(`${si}:${num}`);
      if (own !== undefined) return [`${si}:${num}`, own, si];
      for (const [k, v] of m) {
        const [s, n] = k.split(":");
        if (n === num) return [k, v, Number(s)];
      }
      return undefined;
    }
    let divisions = 1;
    const toFrac = (d: number): Fraction => {
      // MusicXML duration은 정수(분할 수) — 소수가 오면 가장 가까운 정수로 맞춘다.
      return frac(Math.round(d), 4 * divisions);
    };
    // 이음줄·범위 기호 진행 상태 (오선·번호별)
    const openSlurs = new Map<string, { voice: number; start: Position }>();
    const openWedges = new Map<string, { start: Position; type: "crescendo" | "diminuendo" }>();
    const openOctaves = new Map<string, { start: Position; shift: 8 | -8 | 15 | -15 }>();
    const openPedals = new Map<number, Position>();
    let openEnding: number[] | null = null;
    // 잇단음표 묶음 (오선:성부 → 그룹 ID)
    const openTuplets = new Map<string, { id: Id; ratio: string; explicit: boolean }>();
    const lastEvent = new Map<string, ChordEvent | VoiceEvent>();

    mEls.slice(0, measures.length).forEach((mEl, mi) => {
      measureLabel = measureNumbers[mi]!;
      const measure = measures[mi]!;
      const measureId = measure.id;
      let cursor: Fraction = ZERO;
      let maxCursor: Fraction = ZERO;
      /** 이 마디가 속한 번호 괄호 (앞 마디에서 이어지거나 이 마디 왼쪽 세로줄에서 시작). */
      let measureEnding: number[] | null = openEnding;
      const advance = (d: Fraction) => {
        cursor = add(cursor, d);
        if (cmp(cursor, maxCursor) > 0) maxCursor = cursor;
      };
      const here = (extra: Fraction = ZERO): Position => ({ measureId, offset: add(cursor, extra) });
      const staffIdxOf = (e: El) => Math.min(staffCount, Math.max(1, int(e, "staff") ?? 1)) - 1;

      for (const c of kids(mEl)) {
        switch (c.nodeName) {
          case "attributes":
            readAttributes(c);
            break;
          case "note":
            readNote(c);
            break;
          case "backup": {
            cursor = sub(cursor, toFrac(int(c, "duration") ?? 0));
            if (cmp(cursor, ZERO) < 0) cursor = ZERO;
            break;
          }
          case "forward":
            advance(toFrac(int(c, "duration") ?? 0));
            break;
          case "direction":
            readDirection(c);
            break;
          case "barline":
            readBarline(c);
            break;
          case "print":
            if (pi === 0 && attr(c, "new-system") === "yes" && mi > 0) measure.systemBreak = true;
            if (attr(c, "new-page") === "yes") {
              // 페이지 나눔은 모델에 없다: 줄바꿈으로 바꾸고 보고한다.
              if (pi === 0 && mi > 0) measure.systemBreak = true;
              lose("print/new-page(줄바꿈으로 바꿈)");
            }
            break;
          case "sound":
            if (pi === 0 && attr(c, "tempo")) addTempo(here(), Number(attr(c, "tempo")), frac(1, 4), undefined);
            break;
          default:
            lose(`measure/${c.nodeName}`);
        }
      }
      if (pi === 0) contentLength[mi] = maxCursor;
      if (pi === 0 && measureEnding) measure.ending = [...measureEnding];

      // ── 속성 ──
      function readAttributes(a: El) {
        const d = int(a, "divisions");
        if (d) divisions = d;
        if (pi === 0) {
          const t = kid(a, "time");
          if (t) {
            const beats = int(t, "beats");
            const bt = int(t, "beat-type");
            if (beats && bt && Number.isInteger(beats)) {
              if (!timeSignatures.some((x) => x.measureId === measureId)) timeSignatures.push({ id: ids(), measureId, numerator: beats, denominator: bt });
            } else lose("time/복합 박자");
            if (attr(t, "print-object") === "no") lose("time/숨김");
          }
        }
        const k = kid(a, "key");
        if (k && isKeySource) {
          const written = int(k, "fifths");
          if (written === undefined) lose("key/비표준 조표");
          else if (!keySignatures.some((x) => x.measureId === measureId)) {
            const mode = text(k, "mode");
            keySignatures.push({
              id: ids(),
              measureId,
              fifths: written + intervalFifths(instrument.transposition),
              mode: mode === "minor" ? "minor" : mode === "major" ? "major" : "none",
            });
          }
        }
        for (const cl of kids(a, "clef")) {
          const si = Math.min(staffCount, Number(attr(cl, "number") ?? 1)) - 1;
          const clef = readClef(cl);
          const st = staves[si]!;
          const pos = here();
          st.clefs = st.clefs.filter((x) => !(x.position.measureId === pos.measureId && cmp(x.position.offset, pos.offset) === 0));
          st.clefs.push({ id: ids(), position: pos, clef });
        }
        unknown(a, new Set(["divisions", "key", "time", "staves", "clef", "transpose", "staff-details"]), "attributes");
      }

      function readClef(cl: El): Clef {
        const sign = text(cl, "sign");
        if (sign === "percussion") return CLEFS.percussion;
        if (sign === "G" || sign === "F" || sign === "C") {
          const line = int(cl, "line") ?? (sign === "G" ? 2 : sign === "F" ? 4 : 3);
          return { sign, line, octaveChange: int(cl, "clef-octave-change") ?? 0 };
        }
        lose(`clef/${sign ?? "?"}`);
        return CLEFS.treble;
      }

      // ── 음표 ──
      function readNote(n: El) {
        unknown(
          n,
          new Set(["chord", "pitch", "unpitched", "rest", "duration", "tie", "voice", "type", "dot", "time-modification", "staff", "notations", "grace", "cue"]),
          "note",
        );
        if (kid(n, "grace")) {
          lose("note/grace(꾸밈음)");
          return;
        }
        if (kid(n, "cue")) {
          lose("note/cue(작은 음표)");
          advance(toFrac(int(n, "duration") ?? 0));
          return;
        }
        const si = staffIdxOf(n);
        const voice = voiceOf(si, text(n, "voice"));
        const vkey = `${si}:${voice.number}`;
        const isChordTone = !!kid(n, "chord");
        let len = toFrac(int(n, "duration") ?? 0);
        const restEl = kid(n, "rest");

        if (restEl && attr(restEl, "measure") === "yes") {
          // 온마디 쉼표 = 빈 성부 (모델 관례)
          if (attr(n, "print-object") === "no") voice.hideRests = true;
          advance(len);
          return;
        }
        if (isChordTone) {
          const prev = lastEvent.get(vkey);
          if (prev?.kind === "chord" && !restEl) {
            const note: { id: Id; pitch: Pitch; tieToNext?: boolean } = { id: ids(), pitch: readPitch(n) };
            readTie(n, note);
            if (kid(n, "accidental")) xmlAccidental.add(note.id);
            prev.notes.push(note);
            readNotations(n, prev, si, voice.number, false);
          } else lose("note/chord(앞 음 없음)");
          return;
        }
        const tm = kid(n, "time-modification");
        const ratio = tm ? { actual: int(tm, "actual-notes") ?? 1, normal: int(tm, "normal-notes") ?? 1 } : undefined;
        const duration = readDuration(n, len, ratio);
        const exact = durationLength(duration);
        // 표기 길이와 파일의 길이(정수 분할)가 다른 경우
        if (cmp(exact, len) !== 0) {
          const diff = sub(exact, len);
          const tol = frac(1, 4 * divisions);
          if (cmp(diff.n < 0 ? frac(-diff.n, diff.d) : diff, tol) <= 0) {
            // 반올림 차이(예: 7:4 잇단음표를 정수 분할로 적은 파일): 표기 길이를 믿는다.
            len = exact;
          } else if (restEl && cmp(cursor, ZERO) === 0 && duration.value === "whole" && !ratio) {
            // 박자와 관계없이 온쉼표로 적은 온마디 쉼표 (measure="yes" 없음)
            if (attr(n, "print-object") === "no") voice.hideRests = true;
            advance(len);
            return;
          } else lose("note/표기 길이와 실제 길이 불일치");
        }
        const base = { id: ids(), position: here(), duration };
        const ev: VoiceEvent = restEl ? { ...base, kind: "rest" } : { ...base, kind: "chord", notes: [{ id: ids(), pitch: readPitch(n) }] };
        if (restEl && attr(n, "print-object") === "no") voice.hideRests = true;
        if (ev.kind === "chord") {
          readTie(n, ev.notes[0]!);
          if (kid(n, "accidental")) xmlAccidental.add(ev.notes[0]!.id);
        }
        // 잇단음표 묶음
        const tupletEls = kids(kid(n, "notations"), "tuplet");
        const tStart = tupletEls.some((t) => attr(t, "type") === "start");
        const tStop = tupletEls.some((t) => attr(t, "type") === "stop");
        if (ratio && (ratio.actual !== ratio.normal)) {
          const rkey = `${ratio.actual}:${ratio.normal}`;
          let g = openTuplets.get(vkey);
          if (tStart || !g || g.ratio !== rkey) {
            g = { id: ids(), ratio: rkey, explicit: tStart };
            openTuplets.set(vkey, g);
          }
          ev.tupletGroupId = g.id;
          if (tStop) openTuplets.delete(vkey);
        } else openTuplets.delete(vkey);
        // 빔 1단계
        const b1 = kids(n, "beam").find((b) => (attr(b, "number") ?? "1") === "1");
        const bs = b1 ? text(b1) : undefined;
        beam1.set(ev.id, bs === "begin" || bs === "continue" || bs === "end" ? bs : undefined);

        voice.events.push(ev);
        lastEvent.set(vkey, ev);
        if (ev.kind === "chord") readNotations(n, ev, si, voice.number, true);
        advance(len);
      }

      function readPitch(n: El): Pitch {
        const p = kid(n, "pitch");
        if (p) {
          const alterRaw = Number(text(p, "alter") ?? 0);
          const alter = Math.round(alterRaw);
          if (alter !== alterRaw) lose("pitch/미분음(alter 소수)");
          return { step: (text(p, "step") ?? "C") as Step, alter: Math.max(-2, Math.min(2, alter)), octave: int(p, "octave") ?? 4 };
        }
        const u = kid(n, "unpitched");
        if (u) {
          const step = (text(u, "display-step") ?? "E") as Step;
          const octave = int(u, "display-octave") ?? 4;
          if (!instrument.unpitched) lose("note/unpitched(음높이 있는 악기)");
          else if (instrument.id === "imported") instrument.unpitched.display = { step, octave };
          return { step, alter: 0, octave };
        }
        return { step: "C", alter: 0, octave: 4 };
      }

      function readTie(n: El, note: { id: Id; pitch: Pitch; tieToNext?: boolean }) {
        if (kids(n, "tie").some((t) => attr(t, "type") === "start")) note.tieToNext = true;
      }

      function readDuration(n: El, len: Fraction, ratio?: { actual: number; normal: number }): Duration {
        const tuplet = ratio && ratio.actual !== ratio.normal ? ratio : undefined;
        const t = text(n, "type");
        const value = t ? TYPE_VALUE[t] : undefined;
        if (value) return { value, dots: Math.min(3, kids(n, "dot").length), ...(tuplet ? { tuplet } : {}) };
        // <type>이 없으면 길이로 음표 종류를 찾는다.
        for (const v of NOTE_VALUES)
          for (let dots = 0; dots <= 3; dots++) {
            const d: Duration = { value: v, dots, ...(tuplet ? { tuplet } : {}) };
            if (cmp(durationLength(d), len) === 0) return d;
          }
        lose("note/길이 해석 실패");
        return { value: "quarter", dots: 0 };
      }

      function readNotations(n: El, ev: ChordEvent, si: number, voiceNo: number, first: boolean) {
        const marks: EventMark[] = [];
        for (const nt of kids(n, "notations")) {
          for (const c of kids(nt)) {
            switch (c.nodeName) {
              case "articulations":
                for (const a of kids(c)) {
                  const m = ARTIC_MARK[a.nodeName];
                  if (m) marks.push(m);
                  else lose(`articulations/${a.nodeName}`);
                }
                break;
              case "ornaments":
                for (const o of kids(c)) {
                  const m = ORNAMENT_MARK[o.nodeName];
                  if (m) marks.push(m);
                  else if (o.nodeName !== "accidental-mark") lose(`ornaments/${o.nodeName}`);
                  else lose("ornaments/accidental-mark");
                }
                break;
              case "fermata":
                marks.push("fermata");
                break;
              case "slur": {
                const key = `${si}:${attr(c, "number") ?? "1"}`;
                const type = attr(c, "type");
                if (type === "start") openSlurs.set(key, { voice: voiceNo, start: ev.position });
                else if (type === "stop") {
                  // 같은 오선에서 찾고, 없으면 다른 오선에서 시작한 같은 번호(오선을 건너는 이음줄)를 찾는다. 기호는 시작 오선에 둔다.
                  const found = findOpen(openSlurs, si, attr(c, "number") ?? "1");
                  if (found) {
                    const [k, s, ssi] = found;
                    staves[ssi]!.marks!.push({ id: ids(), kind: "slur", voice: s.voice, start: s.start, end: ev.position });
                    openSlurs.delete(k);
                  }
                }
                break;
              }
              case "tied":
              case "tuplet":
                break;
              default:
                lose(`notations/${c.nodeName}`);
            }
          }
        }
        if (!first) {
          // 화음의 다른 음에 붙은 기호는 같은 이벤트 기호로 합친다.
          for (const m of marks) if (!ev.marks?.includes(m)) (ev.marks ??= []).push(m);
          return;
        }
        if (marks.length) ev.marks = [...new Set(marks)];
      }

      // ── 방향 기호 ──
      function readDirection(d: El) {
        const off = int(d, "offset");
        const pos = here(off ? toFrac(off) : ZERO);
        const si = staffIdxOf(d);
        const st = staves[si]!;
        const placement = attr(d, "placement") === "below" ? "below" : "above";
        const types = kids(d, "direction-type").flatMap((t) => kids(t));
        const sound = kid(d, "sound");
        const words = types.filter((t) => t.nodeName === "words").map((w) => w.textContent?.trim() ?? "").filter(Boolean);
        const metronome = types.find((t) => t.nodeName === "metronome");
        const jumpAttr = sound && (attr(sound, "dacapo") || attr(sound, "dalsegno") || attr(sound, "fine") || attr(sound, "tocoda"));
        const jumpFromText = words.length === 1 ? JUMP_BY_TEXT.get(words[0]!.toLowerCase()) : undefined;
        let wordsUsed = false;

        if (metronome || (sound && attr(sound, "tempo"))) {
          if (pi === 0) {
            const unit = metronome ? TYPE_VALUE[text(metronome, "beat-unit") ?? "quarter"] ?? "quarter" : "quarter";
            const dotted = metronome ? kids(metronome, "beat-unit-dot").length > 0 : false;
            const beat = dotted ? durationLength({ value: unit, dots: 1 }) : durationLength({ value: unit, dots: 0 });
            const perMinute = metronome ? Number(text(metronome, "per-minute")) : NaN;
            // 메트로놈 표시가 없으면 <sound tempo>(4분음표 기준 bpm)를 쓴다.
            if (Number.isFinite(perMinute) && perMinute > 0) addTempo(pos, perMinute, beat, words.length ? words.join(" ") : undefined);
            else addTempo(pos, Number(attr(sound, "tempo")), frac(1, 4), words.length ? words.join(" ") : undefined);
          }
          wordsUsed = true;
        }
        if (jumpAttr || jumpFromText) {
          if (pi === 0) {
            const j = jumpFromText ?? (attr(sound, "fine") ? "fine" : attr(sound, "tocoda") ? "to-coda" : attr(sound, "dacapo") ? "dc" : "ds");
            measure.jump = j;
          }
          wordsUsed = true;
        }
        for (const t of types) {
          switch (t.nodeName) {
            case "dynamics":
              for (const dyn of kids(t)) {
                if ((DYNAMICS as readonly string[]).includes(dyn.nodeName))
                  st.marks!.push({ id: ids(), kind: "dynamic", position: pos, value: dyn.nodeName as DynamicValue });
                else lose(`dynamics/${dyn.nodeName}`);
              }
              break;
            case "words":
              if (!wordsUsed) {
                const s = t.textContent?.trim();
                if (s) st.marks!.push({ id: ids(), kind: "text", position: pos, text: s, placement });
              }
              break;
            case "wedge": {
              const key = `${si}:${attr(t, "number") ?? "1"}`;
              const type = attr(t, "type");
              if (type === "crescendo" || type === "diminuendo") openWedges.set(key, { start: pos, type });
              else if (type === "stop") {
                const found = findOpen(openWedges, si, attr(t, "number") ?? "1");
                if (found) {
                  const [k, w, wsi] = found;
                  staves[wsi]!.marks!.push({ id: ids(), kind: "hairpin", start: w.start, end: pos, type: w.type });
                  openWedges.delete(k);
                }
              }
              break;
            }
            case "pedal": {
              const type = attr(t, "type");
              const startPedal = () => openPedals.set(si, pos);
              const stopPedal = () => {
                const s = openPedals.get(si);
                if (s) st.marks!.push({ id: ids(), kind: "pedal", start: s, end: pos });
                openPedals.delete(si);
              };
              if (type === "start") startPedal();
              else if (type === "stop") stopPedal();
              else if (type === "change") {
                stopPedal();
                startPedal();
              } else lose(`pedal/${type}`);
              break;
            }
            case "octave-shift": {
              const key = `${si}:${attr(t, "number") ?? "1"}`;
              const type = attr(t, "type");
              const size = Number(attr(t, "size") ?? 8);
              if (type === "down" || type === "up") {
                const s = (size >= 15 ? 15 : 8) * (type === "down" ? 1 : -1);
                openOctaves.set(key, { start: pos, shift: s as 8 | -8 | 15 | -15 });
              } else if (type === "stop") {
                const o = openOctaves.get(key);
                if (o) {
                  st.marks!.push({ id: ids(), kind: "octave", start: o.start, end: pos, shift: o.shift });
                  openOctaves.delete(key);
                }
              }
              break;
            }
            case "segno":
              if (pi === 0) measure.segno = true;
              break;
            case "coda":
              if (pi === 0) measure.coda = true;
              break;
            case "metronome":
              break;
            default:
              lose(`direction-type/${t.nodeName}`);
          }
        }
        unknown(d, new Set(["direction-type", "offset", "staff", "sound", "voice"]), "direction");
      }

      function readBarline(b: El) {
        const loc = attr(b, "location") ?? "right";
        const style = text(b, "bar-style");
        const rep = kid(b, "repeat");
        const end = kid(b, "ending");
        if (loc === "left") {
          if (rep && attr(rep, "direction") === "forward" && pi === 0) measure.repeatStart = true;
          if (end && attr(end, "type") === "start") {
            const nums = (attr(end, "number") ?? "1").split(/[,\s]+/).map(Number).filter((x) => Number.isInteger(x) && x > 0);
            openEnding = nums.length ? nums : [1];
            measureEnding = openEnding;
          }
        } else if (loc === "right") {
          if (pi === 0) {
            if (rep && attr(rep, "direction") === "backward") measure.repeatEnd = true;
            else if (style) {
              const s = BAR_STYLE_IN[style];
              const last = mi === measures.length - 1;
              if (s && !(last && s === "final")) measure.barline = s;
              else if (!s) lose(`barline/${style}`);
            }
          }
        }
        if (loc === "right" && end && (attr(end, "type") === "stop" || attr(end, "type") === "discontinue")) openEnding = null;
        unknown(b, new Set(["bar-style", "repeat", "ending", "segno", "coda", "fermata"]), "barline");
      }
    });
    measureLabel = "";
    if (openEnding && pi === 0) {
      // 끝나지 않은 번호 괄호는 마지막 마디까지로 본다.
      openEnding = null;
    }

    // 첫 마디 음자리표가 없으면 높은음자리표 (보고)
    staves.forEach((st, si) => {
      if (!st.clefs.some((c) => c.position.measureId === measures[0]!.id && cmp(c.position.offset, ZERO) === 0)) {
        st.clefs.unshift({ id: ids(), position: { measureId: measures[0]!.id, offset: ZERO }, clef: instrument.unpitched ? CLEFS.percussion : CLEFS.treble });
        notes.push(`${part.name}: ${si + 1}번째 오선의 첫 음자리표가 없어 ${instrument.unpitched ? "타악기" : "높은"}음자리표로 두었습니다.`);
      }
      if (!st.voices.some((v) => v.number === 1)) st.voices.push({ id: ids(), number: 1, events: [] });
      st.voices.sort((a, b) => a.number - b.number);
      if (!st.marks!.length) delete st.marks;
    });
    if (openSlurs.size || openWedges.size || openOctaves.size || openPedals.size) notes.push(`${part.name}: 끝나지 않은 이음줄·헤어핀·옥타브 선·페달을 버렸습니다.`);
    parts.push(part);
  });

  // 시간축 기본값
  const firstId = measures[0]!.id;
  if (!timeSignatures.some((t) => t.measureId === firstId)) {
    timeSignatures.unshift({ id: ids(), measureId: firstId, numerator: 4, denominator: 4 });
    notes.push("첫 마디 박자표가 없어 4/4로 두었습니다.");
  }
  if (!keySignatures.some((k) => k.measureId === firstId)) keySignatures.unshift({ id: ids(), measureId: firstId, fifths: 0, mode: "major" });
  if (!tempos.some((t) => t.position.measureId === firstId && cmp(t.position.offset, ZERO) === 0)) {
    tempos.unshift({ id: ids(), position: { measureId: firstId, offset: ZERO }, bpm: 120, beatUnit: frac(1, 4) });
    notes.push("곡 첫머리 템포가 없어 4분음표 = 120으로 두었습니다.");
  }

  const now = new Date().toISOString();
  const project: Project = {
    id: ids(),
    title,
    composer,
    mode: "classical",
    skillLevel: "intermediate",
    revision: 0,
    createdAt: now,
    updatedAt: now,
    measures,
    timeline: { timeSignatures, keySignatures, tempos },
    parts,
  };

  // 못갖춘마디: 첫 마디가 implicit이고 박자표보다 짧으면 실제 길이로 둔다.
  {
    const tl0 = buildTimeline(project);
    const len0 = tl0.measureLengths[0]!;
    if (attr(firstMeasures[0], "implicit") === "yes" && cmp(contentLength[0]!, ZERO) > 0 && cmp(contentLength[0]!, len0) < 0)
      measures[0]!.actualLength = contentLength[0]!;
  }

  // 수동 빔 복원: MusicXML 빔 묶음과 자동 규칙이 다른 곳만 표시한다.
  const tl = buildTimeline(project);
  for (const part of parts)
    for (const st of part.staves)
      for (const v of st.voices) {
        measures.forEach((m, mi) => {
          const evs = v.events.filter((e) => e.position.measureId === m.id).sort((a, b) => cmp(a.position.offset, b.position.offset));
          if (evs.length < 2) return;
          const auto = beamGroups(evs, beatGroupLength(tl.timeSignatureAt(mi)));
          const groupOf = new Map<Id, number>();
          auto.forEach((g, gi) => g.forEach((id) => groupOf.set(id, gi)));
          for (let i = 1; i < evs.length; i++) {
            const a = evs[i - 1]!;
            const b = evs[i]!;
            const ga = groupOf.get(a.id);
            const autoJoined = ga !== undefined && ga === groupOf.get(b.id);
            const sa = beam1.get(a.id);
            const sb = beam1.get(b.id);
            const xmlJoined = (sa === "begin" || sa === "continue") && (sb === "continue" || sb === "end");
            if (xmlJoined && !autoJoined) b.beam = "join";
            else if (!xmlJoined && autoJoined && b.kind === "chord") b.beam = "break";
          }
        });
      }

  // 친절 임시표: MusicXML에 임시표가 있는데 규칙상 필요 없으면 forceAccidental.
  for (const part of parts)
    for (const st of part.staves)
      for (const m of measures) {
        const acc = accidentalsForMeasure(project, part, st, m.id, tl);
        for (const v of st.voices)
          for (const e of v.events)
            if (e.kind === "chord" && e.position.measureId === m.id)
              for (const n of e.notes) if (xmlAccidental.has(n.id) && acc.get(n.id) === null) n.forceAccidental = true;
      }

  const lost: LossItem[] = [...loss.entries()].map(([element, x]) => ({ element, count: x.count, measures: x.measures })).sort((a, b) => b.count - a.count);
  return { project, report: { lost, notes, issues: validateProject(project) } };

  function addTempo(position: Position, bpm: number, beatUnit: Fraction, text: string | undefined) {
    if (!Number.isFinite(bpm) || bpm <= 0) return;
    if (tempos.some((t) => t.position.measureId === position.measureId && cmp(t.position.offset, position.offset) === 0)) return;
    tempos.push({ id: ids(), position, bpm, beatUnit, ...(text ? { text } : {}) });
  }

  function resolveInstrument(info: PartInfo, transposition: { diatonic: number; chromatic: number }): Instrument {
    const sameTr = (a: { diatonic: number; chromatic: number }) => a.diatonic === transposition.diatonic && a.chromatic === transposition.chromatic;
    const ALIAS: Record<string, string> = { klavier: "piano", pianoforte: "piano", violine: "violin", geige: "violin", bratsche: "viola", violoncello: "cello", kontrabass: "contrabass", "double bass": "contrabass", flöte: "flute", horn: "horn-f", trumpet: "trumpet-bb", clarinet: "clarinet-bb" };
    const specs = Object.values(INSTRUMENTS);
    const lookup = (name: string) => {
      const n = name.toLowerCase().trim();
      const exact = specs.find((s) => s.name.toLowerCase() === n) ?? (ALIAS[n] ? INSTRUMENTS[ALIAS[n]!] : undefined);
      if (exact) return exact;
      // "Piano (right)", "Violin I" 처럼 악기 이름이 낱말로 들어 있으면 그 악기로 본다 (긴 이름 우선).
      const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-zà-ÿ♭#]+/g, " ")} `;
      return [...specs].sort((a, b) => b.name.length - a.name.length).find((s) => words(n).includes(words(s.name)));
    };
    for (const name of [info.instrumentName, info.name]) {
      if (!name) continue;
      const spec = lookup(name);
      if (spec && sameTr(spec.transposition) && !!spec.unpitched === (info.midiUnpitched !== undefined)) {
        const { defaultClefs: _c, abbreviation: _a, ...inst } = spec;
        return structuredClone(inst);
      }
    }
    notes.push(`'${info.instrumentName ?? info.name}' 악기를 카탈로그에서 찾지 못해 일반 악기로 가져왔습니다 (음역 검사 없음).`);
    return {
      id: "imported",
      name: info.instrumentName ?? info.name ?? "Instrument",
      transposition,
      midiProgram: Math.max(0, Math.min(127, info.midiProgram ?? 0)),
      ...(info.midiUnpitched !== undefined ? { unpitched: { midiKey: info.midiUnpitched, display: { step: "E" as Step, octave: 4 } } } : {}),
    };
  }
}

/** 문자열 → DOM (브라우저). Node 시험에서는 xmldom의 DOMParser를 넘긴다. */
export function parseXml(xml: string, Parser: { new (): DOMParser } = DOMParser): Document {
  // 바이트 순서 표시(BOM)·XML 선언 앞 공백은 XML 규격 위반이지만 실제 파일에 흔하다.
  const doc = new Parser().parseFromString(xml.replace(/^\uFEFF?\s+</, "<").replace(/^\uFEFF/, ""), "application/xml");
  const err = doc.getElementsByTagName("parsererror")[0];
  if (err) throw new MusicXMLImportError(`XML을 읽을 수 없습니다: ${err.textContent?.slice(0, 200) ?? ""}`);
  return doc;
}

