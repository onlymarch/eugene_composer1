import {
  Accidental,
  Barline,
  Beam,
  Dot,
  Formatter,
  GhostNote,
  Renderer,
  Stave,
  StaveConnector,
  StaveNote,
  StaveTie,
  ClefNote,
  Tuplet,
  Voice,
  type StemmableNote,
  type Note as VFNote,
} from "vexflow/bravura";
import {
  accidentalsForMeasure,
  beamGroups,
  beatGroupLength,
  buildTimeline,
  clefAt,
  type Clef,
  cmp,
  durationLength,
  type Fraction,
  frac,
  type Id,
  isZero,
  pitchAtStaffPosition,
  type Project,
  sub,
  writtenKeyFifths,
  ZERO,
  add,
  type Pitch,
} from "@composer-ai/score-model";
import type { Adapter } from "./types.js";

/**
 * 후보 A: Score Model → VexFlow 직접 렌더링.
 * 마디 폭 계산·줄바꿈·오선 배치·붙임줄 분할을 이 코드가 직접 한다 (= 우리가 유지해야 할 판각 코드의 양).
 */

const KEY_NAMES = ["Cb", "Gb", "Db", "Ab", "Eb", "Bb", "F", "C", "G", "D", "A", "E", "B", "F#", "C#"];
const keyName = (fifths: number) => KEY_NAMES[fifths + 7] ?? "C";
const VF_DUR: Record<string, string> = { breve: "1/2", whole: "w", half: "h", quarter: "q", eighth: "8", "16th": "16", "32nd": "32", "64th": "64", "128th": "128" };
const VF_ACC: Record<string, string> = { natural: "n", sharp: "#", flat: "b", "double-sharp": "##", "double-flat": "bb" };

function clefName(c: Clef): { name: string; octave: number } {
  if (c.sign === "percussion") return { name: "percussion", octave: 0 };
  if (c.sign === "F") return { name: "bass", octave: 0 };
  if (c.sign === "C") return { name: c.line === 4 ? "tenor" : "alto", octave: 0 };
  return { name: "treble", octave: -c.octaveChange }; // 8vb: 한 옥타브 올려 표시 위치를 맞춤
}

const vfKey = (p: Pick<Pitch, "step" | "octave">, octaveShift: number) => `${p.step.toLowerCase()}/${p.octave + octaveShift}`;

/** 빈 구간을 표준 음길이(2의 거듭제곱)로 분해해 GhostNote를 만든다. */
function ghosts(gap: Fraction): GhostNote[] {
  const out: GhostNote[] = [];
  let rest = gap;
  for (const [d, s] of [[1, "w"], [2, "h"], [4, "q"], [8, "8"], [16, "16"], [32, "32"], [64, "64"]] as const) {
    while (cmp(rest, frac(1, d)) >= 0) {
      out.push(new GhostNote({ duration: s }));
      rest = sub(rest, frac(1, d));
    }
  }
  return out;
}

interface StaffRef {
  partIdx: number;
  staffIdx: number;
  global: number;
}

export function createVexflowAdapter(): Adapter {
  let idToEl = new Map<Id, Element>();

  function render(project: Project, container: HTMLElement) {
    container.innerHTML = "";
    idToEl = new Map();
    const tl = buildTimeline(project);
    const PAGE_W = 1100;
    const LEFT = 90;
    const STAFF_GAP = 95;
    const PART_GAP = 20;
    const SYSTEM_GAP = 50;

    const staves: StaffRef[] = [];
    project.parts.forEach((part, pi) => part.staves.forEach((_, si) => staves.push({ partIdx: pi, staffIdx: si, global: staves.length })));

    // 마디별 노트 생성 (폭 계산과 그리기에 각각 새로 만든다)
    type Built = { voicesByStaff: Voice[][]; notesById: Map<Id, StaveNote>; tuplets: Tuplet[]; beams: Beam[]; extraW: number };
    const build = (mi: number, stavesForClef: Map<number, Clef>): Built => {
      const m = project.measures[mi]!;
      const mLen = tl.measureLengths[mi]!;
      const ts = tl.timeSignatureAt(mi);
      const beatGroup = beatGroupLength(ts);
      const voicesByStaff: Voice[][] = [];
      const notesById = new Map<Id, StaveNote>();
      const tuplets: Tuplet[] = [];
      const beams: Beam[] = [];
      for (const ref of staves) {
        const part = project.parts[ref.partIdx]!;
        const staff = part.staves[ref.staffIdx]!;
        const acc = accidentalsForMeasure(project, part, staff, m.id, tl);
        const activeVoices = staff.voices.filter((v) => v.events.some((e) => e.position.measureId === m.id));
        const multiVoice = activeVoices.length > 1;
        const vfVoices: Voice[] = [];
        staff.voices.forEach((v, vi) => {
          const evs = v.events.filter((e) => e.position.measureId === m.id).sort((a, b) => cmp(a.position.offset, b.position.offset));
          if (evs.length === 0 && vi > 0) return;
          const voice = new Voice({ numBeats: mLen.n, beatValue: mLen.d }).setMode(Voice.Mode.SOFT);
          const tickables: VFNote[] = [];
          const stem = multiVoice ? (v.number % 2 === 1 ? 1 : -1) : undefined;
          if (evs.length === 0) {
            const c = clefAt(staff, { measureId: m.id, offset: ZERO }, tl).clef;
            const cn = clefName(c);
            tickables.push(new StaveNote({ keys: [vfKey(pitchAtStaffPosition(4, c), cn.octave)], duration: "wr", alignCenter: true, clef: cn.name }));
          }
          let cursor: Fraction = ZERO;
          const groups = new Map<Id, StaveNote[]>();
          const midClefs = vi === 0 ? staff.clefs.filter((c) => c.position.measureId === m.id && !isZero(c.position.offset)) : [];
          for (const e of evs) {
            if (cmp(e.position.offset, cursor) > 0) tickables.push(...ghosts(sub(e.position.offset, cursor)));
            for (const c of midClefs) if (cmp(c.position.offset, e.position.offset) === 0) tickables.push(new ClefNote(clefName(c.clef).name, "small"));
            const c = clefAt(staff, e.position, tl).clef;
            const cn = clefName(c);
            const value = VF_DUR[e.duration.value]!;
            let note: StaveNote;
            if (e.kind === "rest") {
              note = new StaveNote({ keys: [vfKey(pitchAtStaffPosition(multiVoice ? (stem === 1 ? 6 : 2) : 4, c), cn.octave)], duration: value + "r", clef: cn.name, dots: e.duration.dots });
            } else {
              const sortedNotes = [...e.notes].sort((a, b) => cmp(frac(a.pitch.octave * 7 + "CDEFGAB".indexOf(a.pitch.step)), frac(b.pitch.octave * 7 + "CDEFGAB".indexOf(b.pitch.step))));
              note = new StaveNote({
                keys: sortedNotes.map((n) => vfKey(n.pitch, cn.octave)),
                duration: value,
                clef: cn.name,
                dots: e.duration.dots,
                ...(stem ? { stemDirection: stem } : { autoStem: true }),
              });
              sortedNotes.forEach((n, i) => {
                const a = acc.get(n.id);
                if (a) note.addModifier(new Accidental(VF_ACC[a]!), i);
              });
              (note as unknown as { _ourNotes: Id[] })._ourNotes = sortedNotes.map((n) => n.id);
              (note as unknown as { _ourPitches: Pitch[] })._ourPitches = sortedNotes.map((n) => n.pitch);
              (note as unknown as { _ties: boolean[] })._ties = sortedNotes.map((n) => !!n.tieToNext);
            }
            if (e.duration.dots) Dot.buildAndAttach([note], { all: true });
            note.setAttribute("id", e.id);
            notesById.set(e.id, note);
            if (e.tupletGroupId && e.duration.tuplet) {
              const g = groups.get(e.tupletGroupId) ?? [];
              g.push(note);
              groups.set(e.tupletGroupId, g);
              (note as unknown as { _tuplet: { actual: number; normal: number } })._tuplet = e.duration.tuplet;
            }
            tickables.push(note);
            cursor = add(e.position.offset, durationLength(e.duration));
          }
          voice.addTickables(tickables);
          for (const g of groups.values()) {
            const t = (g[0] as unknown as { _tuplet: { actual: number; normal: number } })._tuplet;
            tuplets.push(new Tuplet(g, { numNotes: t.actual, notesOccupied: t.normal, bracketed: true }));
          }
          for (const ids of beamGroups(evs, beatGroup)) {
            beams.push(new Beam(ids.map((id) => notesById.get(id)! as StemmableNote), !stem));
          }
          vfVoices.push(voice);
        });
        voicesByStaff.push(vfVoices);
        stavesForClef.set(ref.global, clefAt(staff, { measureId: m.id, offset: ZERO }, tl).clef);
      }
      // 마디 시작 변경 기호의 대략 폭
      let extraW = 0;
      const key = project.timeline.keySignatures.find((k) => k.measureId === m.id);
      const tsc = project.timeline.timeSignatures.find((t) => t.measureId === m.id);
      if (key && mi > 0) extraW += 14 * Math.max(1, Math.abs(key.fifths)) + 10;
      if (tsc) extraW += 30;
      return { voicesByStaff, notesById, tuplets, beams, extraW };
    };

    // 1차: 마디 자연 폭
    const natural: number[] = project.measures.map((_, mi) => {
      const b = build(mi, new Map());
      const all = b.voicesByStaff.flat();
      const f = new Formatter();
      b.voicesByStaff.forEach((vs) => vs.length && f.joinVoices(vs));
      const min = f.preCalculateMinTotalWidth(all);
      return Math.max(80, min * 1.4 + 30) + b.extraW;
    });

    // 줄바꿈 (탐욕적)
    const systemStartW = (mi: number) => {
      let w = 40; // 음자리표
      let maxKey = 0;
      for (const ref of staves) maxKey = Math.max(maxKey, Math.abs(writtenKeyFifths(tl.keySignatureAt(mi).fifths, project.parts[ref.partIdx]!)));
      return w + maxKey * 12;
    };
    const systems: number[][] = [];
    let cur: number[] = [];
    let curW = 0;
    project.measures.forEach((_, mi) => {
      const add0 = cur.length === 0 ? systemStartW(mi) : 0;
      if (cur.length && curW + natural[mi]! > PAGE_W - LEFT) {
        systems.push(cur);
        cur = [];
        curW = 0;
      }
      curW += natural[mi]! + (cur.length === 0 ? systemStartW(mi) : add0 * 0);
      cur.push(mi);
    });
    if (cur.length) systems.push(cur);

    const staffY = (ref: StaffRef) => ref.global * STAFF_GAP + ref.partIdx * PART_GAP;
    const systemH = staffY(staves.at(-1)!) + STAFF_GAP + SYSTEM_GAP;
    const height = 80 + systems.length * systemH;
    const renderer = new Renderer(container as HTMLDivElement, Renderer.Backends.SVG);
    renderer.resize(PAGE_W + 20, height);
    const ctx = renderer.getContext();
    ctx.setFont("Arial", 18);
    ctx.fillText(project.title, PAGE_W / 2 - 120, 30);

    const pendingTies = new Map<number, { note: StaveNote; idx: number[]; pitches: Pitch[] } | null>();
    systems.forEach((sys, si) => {
      const y0 = 60 + si * systemH;
      const last = si === systems.length - 1;
      const totalNatural = sys.reduce((s, mi) => s + natural[mi]!, 0) + systemStartW(sys[0]!);
      const scale = last ? Math.min(1, (PAGE_W - LEFT) / totalNatural) : (PAGE_W - LEFT) / totalNatural;
      let x = LEFT;
      const firstStaves: Stave[] = [];
      const lastStaves: Stave[] = [];
      for (const [k, mi] of sys.entries()) {
        const m = project.measures[mi]!;
        const w = (natural[mi]! + (k === 0 ? systemStartW(mi) : 0)) * scale;
        const clefs = new Map<number, Clef>();
        const b = build(mi, clefs);
        const vfStaves = staves.map((ref) => {
          const part = project.parts[ref.partIdx]!;
          const st = new Stave(x, y0 + staffY(ref), w);
          const fifths = writtenKeyFifths(tl.keySignatureAt(mi).fifths, part);
          if (k === 0) {
            st.addClef(clefName(clefs.get(ref.global)!).name);
            if (fifths) st.addKeySignature(keyName(fifths));
          } else {
            const ce = part.staves[ref.staffIdx]!.clefs.find((c) => c.position.measureId === m.id && isZero(c.position.offset));
            if (ce && mi > 0) st.addClef(clefName(ce.clef).name, "small");
            const ke = project.timeline.keySignatures.find((x2) => x2.measureId === m.id);
            if (ke && mi > 0) st.addKeySignature(keyName(fifths), keyName(writtenKeyFifths(tl.keySignatureAt(mi - 1).fifths, part)));
          }
          if (k === 0 && mi > 0) {
            const ke = project.timeline.keySignatures.find((x2) => x2.measureId === m.id);
            if (ke) st.addKeySignature(keyName(fifths), keyName(writtenKeyFifths(tl.keySignatureAt(mi - 1).fifths, part)));
          }
          const tsc = project.timeline.timeSignatures.find((t) => t.measureId === m.id);
          if (tsc) st.addTimeSignature(`${tsc.numerator}/${tsc.denominator}`);
          if (mi === project.measures.length - 1) st.setEndBarType(Barline.type.END);
          if (ref.global === 0) {
            const tempo = project.timeline.tempos.find((t) => t.position.measureId === m.id && isZero(t.position.offset));
            if (tempo) {
              const dotted = tempo.beatUnit.n === 3;
              st.setTempo({ ...(tempo.text ? { name: tempo.text } : {}), duration: dotted ? "q" : "q", dots: dotted ? 1 : 0, bpm: tempo.bpm }, -10);
            }
          }
          st.setContext(ctx);
          return st;
        });
        // 오선 간 음표 시작 위치 정렬
        const startX = Math.max(...vfStaves.map((s) => s.getNoteStartX()));
        vfStaves.forEach((s) => s.setNoteStartX(startX));
        vfStaves.forEach((s) => s.draw());
        if (k === 0) {
          firstStaves.push(...vfStaves);
          project.parts.forEach((part, pi) => {
            const refs = staves.filter((r) => r.partIdx === pi);
            const top = vfStaves[refs[0]!.global]!;
            const bot = vfStaves[refs.at(-1)!.global]!;
            ctx.setFont("Arial", 12);
            ctx.fillText(si === 0 ? part.name : part.abbreviation, 8, (top.getYForLine(2) + bot.getYForLine(2)) / 2 + 4);
            if (refs.length > 1) new StaveConnector(top, bot).setType("brace").setContext(ctx).draw();
          });
          new StaveConnector(vfStaves[0]!, vfStaves.at(-1)!).setType("singleLeft").setContext(ctx).draw();
        }
        project.parts.forEach((_, pi) => {
          const refs = staves.filter((r) => r.partIdx === pi);
          if (refs.length > 1) new StaveConnector(vfStaves[refs[0]!.global]!, vfStaves[refs.at(-1)!.global]!).setType("singleRight").setContext(ctx).draw();
        });
        lastStaves.splice(0, lastStaves.length, ...vfStaves);

        const all = b.voicesByStaff.flat();
        const f = new Formatter();
        b.voicesByStaff.forEach((vs) => vs.length && f.joinVoices(vs));
        f.format(all, Math.max(20, vfStaves[0]!.getNoteEndX() - startX - 10));
        b.voicesByStaff.forEach((vs, gi) => vs.forEach((v) => v.draw(ctx, vfStaves[gi]!)));
        b.beams.forEach((bm) => bm.setContext(ctx).draw());
        b.tuplets.forEach((t) => t.setContext(ctx).draw());

        // 붙임줄: 같은 오선의 다음 음과 연결. 줄이 바뀌면 둘로 나눠 그린다.
        b.voicesByStaff.forEach((vs, gi) =>
          vs.forEach((v, vi) => {
            const key = gi * 16 + vi;
            for (const t of v.getTickables()) {
              if (!(t instanceof StaveNote) || t.isRest()) continue;
              const pending = pendingTies.get(key);
              const pitches = (t as unknown as { _ourPitches?: Pitch[] })._ourPitches ?? [];
              if (pending) {
                const pairs = pending.pitches
                  .map((pp, i) => [i, pitches.findIndex((q) => q.step === pp.step && q.octave === pp.octave && q.alter === pp.alter)] as const)
                  .filter(([, j]) => j >= 0);
                if (pairs.length) {
                  const sameSystem = pending.note.getStave() && pending.note.getStave()!.getY() === t.getStave()!.getY();
                  if (sameSystem) new StaveTie({ firstNote: pending.note, lastNote: t, firstIndexes: pairs.map((p) => pending.idx[p[0]]!), lastIndexes: pairs.map((p) => p[1]) }).setContext(ctx).draw();
                  else {
                    new StaveTie({ firstNote: pending.note, lastNote: null, firstIndexes: pairs.map((p) => pending.idx[p[0]]!), lastIndexes: pairs.map((p) => pending.idx[p[0]]!) }).setContext(ctx).draw();
                    new StaveTie({ firstNote: null, lastNote: t, firstIndexes: pairs.map((p) => p[1]), lastIndexes: pairs.map((p) => p[1]) }).setContext(ctx).draw();
                  }
                }
                pendingTies.set(key, null);
              }
              const ties = (t as unknown as { _ties?: boolean[] })._ties ?? [];
              const idx = ties.map((x, i) => (x ? i : -1)).filter((i) => i >= 0);
              if (idx.length) pendingTies.set(key, { note: t, idx, pitches: idx.map((i) => pitches[i]!) });
            }
          }),
        );
        for (const [id, note] of b.notesById) {
          const el = note.getSVGElement();
          if (!el) continue;
          idToEl.set(id, el);
          const ours = (note as unknown as { _ourNotes?: Id[] })._ourNotes;
          ours?.forEach((nid) => idToEl.set(nid, el));
        }
        x += w;
      }
      void firstStaves;
      void lastStaves;
    });
    return { systems: systems.length };
  }

  return {
    name: "vexflow-direct",
    async init() {},
    async render(project, container) {
      const r = render(project, container);
      return { pages: 1, systems: r.systems };
    },
    locate(noteId) {
      return idToEl.get(noteId) ?? null;
    },
    identify(el) {
      // VexFlow는 이벤트(StaveNote) 단위로 SVG 그룹을 만든다. 화음 안의 개별 음은 구분하지 않는다.
      let cur: Element | null = el;
      while (cur) {
        for (const [id, e] of idToEl) if (e === cur) return id;
        cur = cur.parentElement;
      }
      return null;
    },
    granularity: "event",
  };
}
