import {
  accidentalsForMeasure,
  add,
  beamGroups,
  beamStates,
  type BeamState,
  beatGroupLength,
  buildTimeline,
  type ChordEvent,
  cmp,
  durationLength,
  type Fraction,
  type Id,
  isZero,
  mul,
  frac,
  type Part,
  type Pitch,
  type Project,
  sub,
  type Timeline,
  type VoiceEvent,
  writtenKeyFifths,
  type EventMark,
  JUMP_TEXT,
  type Measure,
  INSTRUMENTS,
  type Position,
  markPositions,
  type Staff,
  type StaffMark,
} from "@composer-ai/score-model";

/**
 * Score Model → MusicXML 4.0 (score-partwise) 최소 내보내기.
 *
 * M1.5 렌더러 비교와 M2 기본 내보내기용이다. 지원 범위:
 *  파트·다중 오선·다중 성부, 음표·쉼표·화음·점·잇단음표·붙임줄·빔·임시표,
 *  조표·박자표·음자리표(마디 중간 포함)·템포·이조, 못갖춘마디.
 *  M3-b: 아티큘레이션·페르마타·장식음, 셈여림·글자·헤어핀·페달·옥타브 선·이음줄,
 *  세로줄 모양·도돌이표·번호 괄호·Segno·Coda·D.C./D.S./Fine/To Coda.
 * 미지원(손실 보고 대상, M4): 가사·레이아웃.
 *
 * 모든 <note>에 id 속성(Note ID, 쉼표는 이벤트 ID)을 넣어 렌더러에서 원래 객체를 찾을 수 있게 한다.
 */

const esc = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const gcd = (a: number, b: number): number => (b === 0 ? Math.abs(a) : gcd(b, a % b));
const lcm = (a: number, b: number) => (a / gcd(a, b)) * b;

const ACC: Record<string, string> = {
  natural: "natural",
  sharp: "sharp",
  flat: "flat",
  "double-sharp": "double-sharp",
  "double-flat": "flat-flat",
};

const TYPE: Record<string, string> = {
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

/** 4분음표당 분할 수: 모든 시간 값이 정수가 되는 최소 공배수. */
function computeDivisions(p: Project, tl: Timeline): number {
  let d = 1;
  const addF = (f: Fraction) => {
    const q = mul(f, frac(4));
    d = lcm(d, q.d);
  };
  tl.measureLengths.forEach(addF);
  for (const t of p.timeline.tempos) addF(t.position.offset);
  for (const part of p.parts)
    for (const s of part.staves) {
      s.clefs.forEach((c) => addF(c.position.offset));
      s.marks?.forEach((mk) => markPositions(mk).forEach((pos) => addF(pos.offset)));
      for (const v of s.voices)
        for (const e of v.events) {
          addF(e.position.offset);
          addF(durationLength(e.duration));
        }
    }
  return d;
}

const samePitch = (a: Pitch, b: Pitch) => a.step === b.step && a.alter === b.alter && a.octave === b.octave;

function clefXml(sign: string, line: number, octaveChange: number, staffNo: number, multi: boolean) {
  const n = multi ? ` number="${staffNo}"` : "";
  if (sign === "percussion") return `<clef${n}><sign>percussion</sign></clef>`;
  const oc = octaveChange ? `<clef-octave-change>${octaveChange}</clef-octave-change>` : "";
  return `<clef${n}><sign>${sign}</sign><line>${line}</line>${oc}</clef>`;
}

const ARTIC: Partial<Record<EventMark, string>> = {
  staccato: "<staccato/>",
  staccatissimo: "<staccatissimo/>",
  accent: "<accent/>",
  tenuto: "<tenuto/>",
  marcato: '<strong-accent type="up"/>',
};
const ORNAMENT: Partial<Record<EventMark, string>> = {
  trill: "<trill-mark/>",
  mordent: "<mordent/>",
  "inverted-mordent": "<inverted-mordent/>",
  turn: "<turn/>",
};

/** 음표 기호 → <notations> 안의 요소들. */
function eventMarksXml(marks: readonly EventMark[] | undefined): string {
  if (!marks?.length) return "";
  const a = marks.map((m) => ARTIC[m]).filter(Boolean).join("");
  const o = marks.map((m) => ORNAMENT[m]).filter(Boolean).join("");
  return (o ? `<ornaments>${o}</ornaments>` : "") + (a ? `<articulations>${a}</articulations>` : "") + (marks.includes("fermata") ? `<fermata type="upright"/>` : "");
}

const BRACKETED = new Set(["woodwind", "brass", "percussion", "voice", "strings"]);

const BAR_STYLE = { regular: "regular", double: "light-light", final: "light-heavy", dashed: "dashed", heavy: "heavy" } as const;

/** 빈 마디 온쉼표의 id. 편집기가 클릭 위치(오선·마디)를 되찾는 데 쓴다. */
export const measureRestId = (staffId: Id, measureId: Id) => `mr__${staffId}__${measureId}`;
export function parseMeasureRestId(id: string): { staffId: Id; measureId: Id } | null {
  const m = /^mr__(.+)__(.+)$/.exec(id);
  return m ? { staffId: m[1]!, measureId: m[2]! } : null;
}

export function exportMusicXML(p: Project): string {
  const tl = buildTimeline(p);
  /** 오선 기호를 위치·종류 순으로 정렬한다. 기호를 만든 순서와 관계없이 같은 악보는 같은 파일(번호·순서)이 된다. */
  const KIND_RANK: Record<StaffMark["kind"], number> = { dynamic: 0, text: 1, hairpin: 2, pedal: 3, octave: 4, slur: 5 };
  const canonicalMarks = (ms: readonly StaffMark[] | undefined): StaffMark[] => {
    const key = (m: StaffMark) => {
      const ps = markPositions(m).map((x) => tl.absolute(x));
      const extra = m.kind === "dynamic" ? m.value : m.kind === "text" ? `${m.placement}:${m.text}` : m.kind === "hairpin" ? m.type : m.kind === "octave" ? String(m.shift) : m.kind === "slur" ? String(m.voice) : "";
      return { ps, extra };
    };
    return [...(ms ?? [])].sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      return cmp(ka.ps[0]!, kb.ps[0]!) || KIND_RANK[a.kind] - KIND_RANK[b.kind] || cmp(ka.ps.at(-1)!, kb.ps.at(-1)!) || (ka.extra < kb.extra ? -1 : ka.extra > kb.extra ? 1 : 0);
    });
  };
  const div = computeDivisions(p, tl);
  const dv = (f: Fraction) => {
    const q = mul(f, frac(4 * div));
    return q.n / q.d;
  };
  const measureIdx = (id: Id) => tl.measureIndex.get(id)!;
  const pickup = p.measures[0]?.actualLength !== undefined;

  const out: string[] = [];
  out.push(`<?xml version="1.0" encoding="UTF-8" standalone="no"?>`);
  out.push(
    `<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">`,
  );
  out.push(`<score-partwise version="4.0">`);
  out.push(`<work><work-title>${esc(p.title)}</work-title></work>`);
  out.push(`<identification>`);
  if (p.composer) out.push(`<creator type="composer">${esc(p.composer)}</creator>`);
  out.push(`<encoding><software>COMPOSER AI</software></encoding></identification>`);
  out.push(`<part-list>`);
  // 같은 계열(목관·금관·타악기·성악·현)이 둘 이상 이어지면 꺾쇠로 묶는다.
  const familyOf = (i: number) => {
    const part = p.parts[i];
    return part ? (part.instrument.family ?? INSTRUMENTS[part.instrument.id]?.family) : undefined;
  };
  const groupStart = new Map<number, { number: number; family: string }>();
  const groupStop = new Map<number, number>();
  {
    let gno = 0;
    for (let i = 0; i < p.parts.length; ) {
      const f = familyOf(i);
      let j = i;
      while (j + 1 < p.parts.length && familyOf(j + 1) === f) j++;
      if (f && BRACKETED.has(f) && j > i) {
        gno++;
        groupStart.set(i, { number: gno, family: f });
        groupStop.set(j, gno);
      }
      i = j + 1;
    }
  }
  p.parts.forEach((part, i) => {
    const pid = `P${i + 1}`;
    const g = groupStart.get(i);
    if (g)
      out.push(
        `<part-group type="start" number="${g.number}"><group-symbol>bracket</group-symbol>` +
          `<group-barline>${g.family === "voice" ? "no" : "yes"}</group-barline></part-group>`,
      );
    out.push(
      `<score-part id="${pid}"><part-name>${esc(part.name)}</part-name>` +
        `<part-abbreviation>${esc(part.abbreviation)}</part-abbreviation>` +
        `<score-instrument id="${pid}-I1"><instrument-name>${esc(part.instrument.name)}</instrument-name></score-instrument>` +
        (part.instrument.unpitched
          ? `<midi-instrument id="${pid}-I1"><midi-channel>10</midi-channel>` +
            `<midi-unpitched>${part.instrument.unpitched.midiKey + 1}</midi-unpitched></midi-instrument></score-part>`
          : `<midi-instrument id="${pid}-I1"><midi-channel>${(i % 15) + (i >= 9 ? 2 : 1)}</midi-channel>` +
            `<midi-program>${part.instrument.midiProgram + 1}</midi-program></midi-instrument></score-part>`),
    );
    const stop = groupStop.get(i);
    if (stop !== undefined) out.push(`<part-group type="stop" number="${stop}"/>`);
  });
  out.push(`</part-list>`);

  // 음높이 없는 타악기 파트는 <pitch> 대신 <unpitched>(표시 위치)를 쓴다.
  // 타악기 음표에는 악기 참조를 단다. 없으면 MuseScore 3.2.3이 midi-unpitched를 쓰지 않고 표시 위치를 소리 번호로 쓴다.
  let unpitched = false;
  let instrumentRef = "";
  p.parts.forEach((part, pi) => {
    unpitched = !!part.instrument.unpitched;
    instrumentRef = unpitched ? `<instrument id="P${pi + 1}-I1"/>` : "";
    out.push(`<part id="P${pi + 1}">`);
    writePart(part, pi === 0);
    out.push(`</part>`);
  });
  out.push(`</score-partwise>`);
  return out.join("\n");

  function writePart(part: Part, isFirstPart: boolean) {
    const multi = part.staves.length > 1;
    // 붙임줄 시작 상태: 오선·성부별로 마지막 음의 tieToNext 음높이들.
    const pendingTies = new Map<string, Pitch[]>();
    // 잇단음표 그룹의 첫·마지막 이벤트.
    const tupletEdges = new Map<Id, { first: Id; last: Id }>();
    for (const s of part.staves)
      for (const v of s.voices) {
        const sorted = [...v.events]
          .filter((e) => e.tupletGroupId)
          .sort((a, b) => cmp(tl.absolute(a.position), tl.absolute(b.position)));
        for (const e of sorted) {
          const g = tupletEdges.get(e.tupletGroupId!);
          if (g) g.last = e.id;
          else tupletEdges.set(e.tupletGroupId!, { first: e.id, last: e.id });
        }
      }

    p.measures.forEach((m, mi) => {
      const number = pickup ? mi : mi + 1;
      const implicit = pickup && mi === 0 ? ` implicit="yes"` : "";
      out.push(`<measure number="${number}"${implicit}>`);
      if (m.systemBreak && mi > 0) out.push(`<print new-system="yes"/>`);
      const mLen = tl.measureLengths[mi]!;
      const endingKey = (x: Measure | undefined) => (x?.ending?.length ? x.ending.join(", ") : "");
      const ending = endingKey(m);
      const endingStarts = ending && endingKey(p.measures[mi - 1]) !== ending;
      const endingStops = ending && endingKey(p.measures[mi + 1]) !== ending;
      if (m.repeatStart || endingStarts) {
        out.push(
          `<barline location="left">${m.repeatStart ? "<bar-style>heavy-light</bar-style>" : ""}` +
            `${endingStarts ? `<ending number="${ending}" type="start">${ending}.</ending>` : ""}` +
            `${m.repeatStart ? `<repeat direction="forward"/>` : ""}</barline>`,
        );
      }

      // 마디 시작 속성
      const attrs: string[] = [];
      if (mi === 0) attrs.push(`<divisions>${div}</divisions>`);
      const key = p.timeline.keySignatures.find((k) => k.measureId === m.id);
      if (key) {
        const mode = key.mode === "none" ? "" : `<mode>${key.mode}</mode>`;
        attrs.push(`<key><fifths>${writtenKeyFifths(key.fifths, part)}</fifths>${mode}</key>`);
      }
      const ts = p.timeline.timeSignatures.find((t) => t.measureId === m.id);
      if (ts) attrs.push(`<time><beats>${ts.numerator}</beats><beat-type>${ts.denominator}</beat-type></time>`);
      if (mi === 0 && multi) attrs.push(`<staves>${part.staves.length}</staves>`);
      part.staves.forEach((s, si) => {
        const c = s.clefs.find((x) => x.position.measureId === m.id && isZero(x.position.offset));
        if (c) attrs.push(clefXml(c.clef.sign, c.clef.line, c.clef.octaveChange, si + 1, multi));
      });
      // 소리 하나인 타악기는 한 줄 오선 관례를 따른다 (남는 줄 = 맨 아랫줄 = 표시 위치 E4).
      if (mi === 0 && part.instrument.unpitched)
        part.staves.forEach((_, si) => attrs.push(`<staff-details${multi ? ` number="${si + 1}"` : ""}><staff-lines>1</staff-lines></staff-details>`));
      const tr = part.instrument.transposition;
      if (mi === 0 && (tr.chromatic !== 0 || tr.diatonic !== 0))
        attrs.push(`<transpose><diatonic>${tr.diatonic}</diatonic><chromatic>${tr.chromatic}</chromatic></transpose>`);
      if (attrs.length) out.push(`<attributes>${attrs.join("")}</attributes>`);

      // 템포 (첫 파트에만)
      if (isFirstPart) {
        for (const t of p.timeline.tempos.filter((x) => x.position.measureId === m.id)) {
          const quarterBpm = t.bpm * (t.beatUnit.n / t.beatUnit.d) * 4;
          const unit = describeBeatUnit(t.beatUnit);
          const off = isZero(t.position.offset) ? "" : `<offset>${dv(t.position.offset)}</offset>`;
          const words = t.text ? `<direction-type><words>${esc(t.text)}</words></direction-type>` : "";
          out.push(
            `<direction placement="above">${words}<direction-type><metronome><beat-unit>${unit.type}</beat-unit>` +
              `${unit.dot ? "<beat-unit-dot/>" : ""}<per-minute>${t.bpm}</per-minute></metronome></direction-type>` +
              `${off}<staff>1</staff><sound tempo="${+quarterBpm.toFixed(3)}"/></direction>`,
          );
        }
      }

      if (isFirstPart && m.segno)
        out.push(`<direction placement="above"><direction-type><segno/></direction-type><staff>1</staff><sound segno="s"/></direction>`);
      if (isFirstPart && m.coda)
        out.push(`<direction placement="above"><direction-type><coda/></direction-type><staff>1</staff><sound coda="c"/></direction>`);

      const ts0 = tl.timeSignatureAt(mi);
      const beatGroup = beatGroupLength(ts0);
      let cursor: Fraction = frac(0);
      const moveTo = (target: Fraction, voiceNo: number, staffNo: number) => {
        const c = cmp(target, cursor);
        if (c > 0) out.push(`<forward><duration>${dv(sub(target, cursor))}</duration><voice>${voiceNo}</voice>${multi ? `<staff>${staffNo}</staff>` : ""}</forward>`);
        if (c < 0) out.push(`<backup><duration>${dv(sub(cursor, target))}</duration></backup>`);
        cursor = target;
      };

      part.staves.forEach((s, si) => {
        const staffNo = si + 1;
        const acc = accidentalsForMeasure(p, part, s, m.id, tl);
        const midClefs = s.clefs
          .filter((c) => c.position.measureId === m.id && !isZero(c.position.offset))
          .sort((a, b) => cmp(a.position.offset, b.position.offset));
        // 이 마디에 음표가 있는 성부가 둘 이상이면 기둥 방향을 고정한다: 홀수 성부 위, 짝수 성부 아래.
        // 오선 기호 → <direction>. 같은 위치에서는 끝(stop)을 시작보다 먼저 쓴다.
        const dirs: { off: Fraction; order: number; xml: string }[] = [];
        const staffTag = `<staff>${staffNo}</staff>`;
        const marks = canonicalMarks(s.marks);
        marks.forEach((mk, k) => {
          const at = (pos: Position, order: number, placement: "above" | "below", type: string) => {
            if (pos.measureId === m.id)
              dirs.push({ off: pos.offset, order, xml: `<direction placement="${placement}"><direction-type>${type}</direction-type>${staffTag}</direction>` });
          };
          const num = (k % 6) + 1;
          switch (mk.kind) {
            case "dynamic":
              at(mk.position, 1, "below", `<dynamics><${mk.value}/></dynamics>`);
              break;
            case "text":
              at(mk.position, 1, mk.placement, `<words>${esc(mk.text)}</words>`);
              break;
            case "hairpin":
              at(mk.start, 1, "below", `<wedge type="${mk.type}" number="${num}"/>`);
              at(mk.end, 0, "below", `<wedge type="stop" number="${num}"/>`);
              break;
            case "pedal":
              at(mk.start, 1, "below", `<pedal type="start" line="yes"/>`);
              at(mk.end, 0, "below", `<pedal type="stop" line="yes"/>`);
              break;
            case "octave": {
              const size = Math.abs(mk.shift);
              const pl = mk.shift > 0 ? "above" : "below";
              at(mk.start, 1, pl, `<octave-shift type="${mk.shift > 0 ? "down" : "up"}" size="${size}" number="${num}"/>`);
              at(mk.end, 0, pl, `<octave-shift type="stop" size="${size}" number="${num}"/>`);
              break;
            }
            case "slur":
              break; // 음표의 <notations>에서 쓴다.
          }
        });
        dirs.sort((a, b) => cmp(a.off, b.off) || a.order - b.order);
        // 첫 성부의 음표 사이에 시간 순서대로 끼워 넣는다 (OSMD는 방향 기호를 뒤따르는 음표에 붙인다).
        // 옥타브 선: MusicXML 규격상 <pitch>는 실제 음높이이고, 표시만 읽는 쪽에서 옮긴다. 그래서 음높이는 그대로 쓴다.
        const slurs = marks.filter((mk): mk is Extract<StaffMark, { kind: "slur" }> => mk.kind === "slur");
        const samePos = (a: Position, b: Position) => a.measureId === b.measureId && cmp(a.offset, b.offset) === 0;

        const activeVoices = s.voices.filter((v) => v.events.some((e) => e.kind === "chord" && e.position.measureId === m.id)).length;
        s.voices.forEach((v, vi) => {
          const voiceNo = staffNo * 4 - 4 + v.number; // 오선마다 고유 성부 번호 (MusicXML 관례)
          const stem: "up" | "down" | null = activeVoices >= 2 ? (v.number % 2 === 1 ? "up" : "down") : null;
          const events = v.events
            .filter((e) => e.position.measureId === m.id)
            .sort((a, b) => cmp(a.position.offset, b.position.offset));
          const tieKey = `${s.id}:${v.number}`;
          if (events.length === 0) {
            if (vi === 0) {
              for (const d of dirs.filter((x) => isZero(x.off))) {
                moveTo(frac(0), voiceNo, staffNo);
                out.push(d.xml);
              }
              moveTo(frac(0), voiceNo, staffNo);
              out.push(
                `<note id="${measureRestId(s.id, m.id)}"${v.hideRests ? ' print-object="no"' : ""}><rest measure="yes"/><duration>${dv(mLen)}</duration><voice>${voiceNo}</voice>${multi ? `<staff>${staffNo}</staff>` : ""}</note>`,
              );
              cursor = mLen;
              for (const d of dirs.filter((x) => !isZero(x.off))) {
                moveTo(d.off, voiceNo, staffNo);
                out.push(d.xml);
              }
              for (const c of midClefs) {
                // 쉼표 마디 중간 음자리표 변경: 위치로 되돌아가 속성만 넣는다.
                moveTo(c.position.offset, voiceNo, staffNo);
                out.push(`<attributes>${clefXml(c.clef.sign, c.clef.line, c.clef.octaveChange, staffNo, multi)}</attributes>`);
              }
            }
            pendingTies.delete(tieKey);
            return;
          }
          moveTo(frac(0), voiceNo, staffNo);
          const beamOf = new Map<Id, (BeamState | undefined)[]>();
          for (const g of beamGroups(events, beatGroup)) {
            const evs = g.map((id) => events.find((e) => e.id === id)!);
            beamStates(evs).forEach((st, i) => beamOf.set(evs[i]!.id, st));
          }
          const clefQueue = vi === 0 ? [...midClefs] : [];
          const dirQueue = vi === 0 ? [...dirs] : [];
          for (const e of events) {
            while (dirQueue.length && cmp(dirQueue[0]!.off, e.position.offset) <= 0) {
              const d = dirQueue.shift()!;
              moveTo(d.off, voiceNo, staffNo);
              out.push(d.xml);
            }
            while (clefQueue.length && cmp(clefQueue[0]!.position.offset, e.position.offset) <= 0) {
              const c = clefQueue.shift()!;
              moveTo(c.position.offset, voiceNo, staffNo);
              out.push(`<attributes>${clefXml(c.clef.sign, c.clef.line, c.clef.octaveChange, staffNo, multi)}</attributes>`);
            }
            moveTo(e.position.offset, voiceNo, staffNo);
            let extra = "";
            if (e.kind === "chord") {
              slurs.forEach((sl, k) => {
                if (sl.voice !== v.number) return;
                if (samePos(sl.end, e.position)) extra += `<slur type="stop" number="${(k % 6) + 1}"/>`;
                if (samePos(sl.start, e.position)) extra += `<slur type="start" number="${(k % 6) + 1}"/>`;
              });
              extra += eventMarksXml(e.marks);
            }
            writeEvent(e, voiceNo, staffNo, multi, acc, beamOf.get(e.id), tupletEdges, pendingTies, tieKey, stem, !!v.hideRests, extra);
            cursor = add(e.position.offset, durationLength(e.duration));
          }
          for (const d of dirQueue) {
            moveTo(d.off, voiceNo, staffNo);
            out.push(d.xml);
          }
          for (const c of clefQueue) {
            moveTo(c.position.offset, voiceNo, staffNo);
            out.push(`<attributes>${clefXml(c.clef.sign, c.clef.line, c.clef.octaveChange, staffNo, multi)}</attributes>`);
          }
        });
      });
      if (isFirstPart && m.jump) {
        moveTo(mLen, 1, 1);
        const snd: Record<string, string> = {
          fine: `fine="yes"`, dc: `dacapo="yes"`, "dc-al-fine": `dacapo="yes"`, "dc-al-coda": `dacapo="yes"`,
          ds: `dalsegno="s"`, "ds-al-fine": `dalsegno="s"`, "ds-al-coda": `dalsegno="s"`, "to-coda": `tocoda="c"`,
        };
        // MuseScore 4는 direction 안의 dalsegno를 만나면 "D.S. al Fine"·"D.S. al Coda"를 "D.S."로 바꾼다.
        // 두 기호만 <sound>를 마디의 직접 자식으로 둔다(MusicXML이 허용하는 위치).
        const sound = `<sound ${snd[m.jump]}/>`;
        const outside = m.jump === "ds-al-fine" || m.jump === "ds-al-coda";
        out.push(
          `<direction placement="above"><direction-type><words>${JUMP_TEXT[m.jump]}</words></direction-type>` +
            `<staff>1</staff>${outside ? "" : sound}</direction>${outside ? sound : ""}`,
        );
      }
      const last = mi === p.measures.length - 1;
      const style = m.repeatEnd ? "light-heavy" : m.barline ? BAR_STYLE[m.barline] : last ? "light-heavy" : null;
      if (style || endingStops || m.repeatEnd) {
        out.push(
          `<barline location="right">${style ? `<bar-style>${style}</bar-style>` : ""}` +
            `${endingStops ? `<ending number="${ending}" type="${m.repeatEnd ? "stop" : "discontinue"}"/>` : ""}` +
            `${m.repeatEnd ? `<repeat direction="backward"/>` : ""}</barline>`,
        );
      }
      out.push(`</measure>`);
    });
  }

  function writeEvent(
    e: VoiceEvent,
    voiceNo: number,
    staffNo: number,
    multi: boolean,
    acc: Map<Id, string | null>,
    beams: (BeamState | undefined)[] | undefined,
    tupletEdges: Map<Id, { first: Id; last: Id }>,
    pendingTies: Map<string, Pitch[]>,
    tieKey: string,
    stem: "up" | "down" | null,
    hideRest: boolean,
    extraNotations: string,
  ) {
    const d = dv(durationLength(e.duration));
    const common = (tieXml: string, notations: string[]) => {
      let s = `<duration>${d}</duration>${tieXml}${e.kind === "chord" ? instrumentRef : ""}<voice>${voiceNo}</voice><type>${TYPE[e.duration.value]}</type>`;
      s += "<dot/>".repeat(e.duration.dots);
      return { s, notations };
    };
    const tupletXml = () => {
      if (!e.duration.tuplet) return { tm: "", notation: "" };
      const { actual, normal } = e.duration.tuplet;
      const tm = `<time-modification><actual-notes>${actual}</actual-notes><normal-notes>${normal}</normal-notes></time-modification>`;
      let notation = "";
      const edge = e.tupletGroupId ? tupletEdges.get(e.tupletGroupId) : undefined;
      if (edge?.first === e.id) notation += `<tuplet type="start" bracket="yes"/>`;
      if (edge?.last === e.id) notation += `<tuplet type="stop"/>`;
      return { tm, notation };
    };
    const beamXml = (beams ?? []).map((b, i) => (b ? `<beam number="${i + 1}">${b}</beam>` : "")).join("");
    const staffXml = multi ? `<staff>${staffNo}</staff>` : "";
    const { tm, notation: tupNotation } = tupletXml();

    if (e.kind === "rest") {
      const { s } = common("", []);
      const nt = tupNotation ? `<notations>${tupNotation}</notations>` : "";
      out.push(`<note id="${esc(e.id)}"${hideRest ? ' print-object="no"' : ""}><rest/>${s}${tm}${staffXml}${nt}</note>`);
      pendingTies.delete(tieKey);
      return;
    }
    const prevTies = pendingTies.get(tieKey) ?? [];
    const nextTies: Pitch[] = [];
    (e as ChordEvent).notes.forEach((n, i) => {
      const stop = prevTies.some((pp) => samePitch(pp, n.pitch));
      const start = !!n.tieToNext;
      if (start) nextTies.push(n.pitch);
      const tie = (stop ? `<tie type="stop"/>` : "") + (start ? `<tie type="start"/>` : "");
      const tied = (stop ? `<tied type="stop"/>` : "") + (start ? `<tied type="start"/>` : "");
      const { s } = common(tie, []);
      const alter = n.pitch.alter ? `<alter>${n.pitch.alter}</alter>` : "";
      const a = acc.get(n.id);
      const accXml = a ? `<accidental>${ACC[a]}</accidental>` : "";
      const notations = tied + (i === 0 ? tupNotation + extraNotations : "");
      out.push(
        `<note id="${esc(n.id)}">${i > 0 ? "<chord/>" : ""}${
          unpitched
            ? `<unpitched><display-step>${n.pitch.step}</display-step><display-octave>${n.pitch.octave}</display-octave></unpitched>`
            : `<pitch><step>${n.pitch.step}</step>${alter}<octave>${n.pitch.octave}</octave></pitch>`
        }` +
          `${s}${accXml}${tm}${stem ? `<stem>${stem}</stem>` : ""}${staffXml}${i === 0 ? beamXml : ""}${notations ? `<notations>${notations}</notations>` : ""}</note>`,
      );
    });
    pendingTies.set(tieKey, nextTies);
  }
}

function describeBeatUnit(u: Fraction): { type: string; dot: boolean } {
  const plain: Record<string, string> = { "1/1": "whole", "1/2": "half", "1/4": "quarter", "1/8": "eighth", "1/16": "16th" };
  const k = `${u.n}/${u.d}`;
  if (plain[k]) return { type: plain[k]!, dot: false };
  // 점음표 박 단위: 3/8 = 점4분음표
  const base = frac(u.n * 2, u.d * 3);
  const bk = `${base.n}/${base.d}`;
  if (plain[bk]) return { type: plain[bk]!, dot: true };
  return { type: "quarter", dot: false };
}
