import { durationLength } from "./duration.js";
import { cmp, gt, isNormalized, isZero, lt, ZERO } from "./fraction.js";
import { toMidi, transposePitch } from "./pitch.js";
import { buildTimeline, eventEnd, TimelineError } from "./timeline.js";
import type { Id, Project, VoiceEvent } from "./types.js";
import { markPositions } from "./marks.js";

/**
 * 검사 결과 등급 (기획서 4.6):
 *  - error: 파일·악보 무결성을 해친다. 편집 트랜잭션을 거부한다.
 *  - warning: 작곡가가 의도했을 수 있다. 적용은 허용하고 알린다.
 *  - suggestion: 선택 가능한 개선점.
 */
export type Severity = "error" | "warning" | "suggestion";

export interface Issue {
  severity: Severity;
  code: string;
  message: string;
  /** 문제 대상 객체 ID. */
  ref?: Id;
}

export const issueKey = (i: Issue) => `${i.code}:${i.ref ?? ""}`;

const isPowerOfTwo = (x: number) => x > 0 && (x & (x - 1)) === 0;

export function validateProject(p: Project): Issue[] {
  const issues: Issue[] = [];
  const err = (code: string, message: string, ref?: Id) =>
    issues.push({ severity: "error", code, message, ...(ref ? { ref } : {}) });
  const warn = (code: string, message: string, ref?: Id) =>
    issues.push({ severity: "warning", code, message, ...(ref ? { ref } : {}) });

  // 1) ID 중복
  const seen = new Set<Id>();
  const checkId = (id: Id) => {
    if (seen.has(id)) err("duplicate-id", `중복된 ID: ${id}`, id);
    seen.add(id);
  };
  checkId(p.id);
  p.measures.forEach((m) => checkId(m.id));
  const tlEvents = [...p.timeline.timeSignatures, ...p.timeline.keySignatures, ...p.timeline.tempos];
  tlEvents.forEach((e) => checkId(e.id));
  for (const part of p.parts) {
    checkId(part.id);
    for (const st of part.staves) {
      checkId(st.id);
      st.clefs.forEach((c) => checkId(c.id));
      st.marks?.forEach((m) => checkId(m.id));
      for (const v of st.voices) {
        checkId(v.id);
        for (const e of v.events) {
          checkId(e.id);
          if (e.kind === "chord") e.notes.forEach((n) => checkId(n.id));
        }
      }
    }
  }

  // 0) 분수 정규화: 비정규 분수는 같은 위치를 다른 값으로 저장하게 만든다 (파일 로딩에서도 거부됨).
  const checkFrac = (f: { n: number; d: number }, ref: Id) => {
    const { n, d } = f;
    if (!isNormalized(f)) err("invalid-fraction", `기약분수가 아닌 시간 값: ${n}/${d}`, ref);
  };
  p.measures.forEach((m) => m.actualLength && checkFrac(m.actualLength, m.id));
  p.timeline.tempos.forEach((t) => (checkFrac(t.position.offset, t.id), checkFrac(t.beatUnit, t.id)));
  for (const part of p.parts)
    for (const st of part.staves) {
      st.clefs.forEach((c) => checkFrac(c.position.offset, c.id));
      st.marks?.forEach((m) => markPositions(m).forEach((pos) => checkFrac(pos.offset, m.id)));
      st.voices.forEach((v) => v.events.forEach((e) => checkFrac(e.position.offset, e.id)));
    }

  if (p.measures.length === 0) {
    err("no-measures", "마디가 하나 이상 있어야 합니다.");
    return issues;
  }
  const firstId = p.measures[0]!.id;
  const measureIds = new Set(p.measures.map((m) => m.id));

  // 2) 시간축 이벤트
  if (!p.timeline.timeSignatures.some((t) => t.measureId === firstId))
    err("missing-initial-time", "첫 마디에 박자표가 없습니다.");
  if (!p.timeline.keySignatures.some((k) => k.measureId === firstId))
    err("missing-initial-key", "첫 마디에 조표가 없습니다.");
  const perMeasure = (events: { id: Id; measureId: Id }[], code: string) => {
    const used = new Set<Id>();
    for (const e of events) {
      if (!measureIds.has(e.measureId)) err("dangling-measure-ref", `없는 마디 참조: ${e.measureId}`, e.id);
      if (used.has(e.measureId)) err(code, "한 마디에 같은 종류의 이벤트가 둘 이상 있습니다.", e.id);
      used.add(e.measureId);
    }
  };
  perMeasure(p.timeline.timeSignatures, "duplicate-time-signature");
  perMeasure(p.timeline.keySignatures, "duplicate-key-signature");
  for (const t of p.timeline.timeSignatures) {
    if (!Number.isInteger(t.numerator) || !Number.isInteger(t.denominator) || t.numerator < 1 || t.denominator < 1)
      err("invalid-time-signature", `잘못된 박자표 ${t.numerator}/${t.denominator}`, t.id);
    else if (!isPowerOfTwo(t.denominator))
      warn("irrational-time-signature", `분모가 2의 거듭제곱이 아닌 박자표(${t.numerator}/${t.denominator})는 외부 프로그램 호환성이 낮습니다.`, t.id);
  }
  for (const k of p.timeline.keySignatures) {
    if (!Number.isInteger(k.fifths) || k.fifths < -7 || k.fifths > 7)
      err("invalid-key-signature", `조표 범위(-7~7)를 벗어났습니다: ${k.fifths}`, k.id);
  }
  for (const t of p.timeline.tempos) {
    if (!measureIds.has(t.position.measureId)) err("dangling-measure-ref", `없는 마디 참조: ${t.position.measureId}`, t.id);
    if (!(t.bpm > 0) || !Number.isFinite(t.bpm)) err("invalid-tempo", `잘못된 템포: ${t.bpm}`, t.id);
  }
  for (const m of p.measures) {
    if (m.actualLength && !gt(m.actualLength, ZERO)) err("invalid-measure-length", "마디 길이는 0보다 커야 합니다.", m.id);
    if (m.ending?.some((n) => !Number.isInteger(n) || n < 1)) err("invalid-ending", "번호 괄호 번호는 1 이상의 정수여야 합니다.", m.id);
  }

  let tl;
  try {
    tl = buildTimeline(p);
  } catch (e) {
    if (e instanceof TimelineError) {
      err("timeline", e.message);
      return issues;
    }
    throw e;
  }

  // 3) 파트·오선·성부
  for (const part of p.parts) {
    if (part.staves.length === 0) err("part-without-staff", `${part.name}에 오선이 없습니다.`, part.id);
    if (!part.name.trim()) warn("empty-part-name", "파트 이름이 비어 있습니다.", part.id);
    for (const st of part.staves) {
      const hasInitialClef = st.clefs.some(
        (c) => c.position.measureId === firstId && isZero(c.position.offset),
      );
      if (!hasInitialClef) err("missing-initial-clef", "오선 시작에 음자리표가 없습니다.", st.id);
      for (const c of st.clefs)
        if (!measureIds.has(c.position.measureId)) err("dangling-measure-ref", `없는 마디 참조: ${c.position.measureId}`, c.id);

      // 오선 기호: 위치가 마디 안(끝 포함)이고 범위는 앞에서 뒤로
      for (const mk of st.marks ?? []) {
        const ps = markPositions(mk);
        if (ps.some((pos) => !measureIds.has(pos.measureId))) {
          err("dangling-measure-ref", "기호가 없는 마디를 가리킵니다.", mk.id);
          continue;
        }
        for (const pos of ps) {
          const L = tl.measureLengths[tl.measureIndex.get(pos.measureId)!]!;
          if (lt(pos.offset, ZERO) || gt(pos.offset, L)) err("mark-out-of-measure", "기호 위치가 마디 밖입니다.", mk.id);
        }
        if (ps.length === 2) {
          const c = cmp(tl.absolute(ps[0]!), tl.absolute(ps[1]!));
          if (mk.kind === "slur" ? c >= 0 : c > 0) err("mark-reversed", "기호의 끝이 시작보다 앞에 있습니다.", mk.id);
        }
        if (mk.kind === "slur") {
          const v = st.voices.find((x) => x.number === mk.voice);
          const at = (pos: { measureId: Id; offset: { n: number; d: number } }) =>
            v?.events.some((e) => e.kind === "chord" && e.position.measureId === pos.measureId && cmp(e.position.offset, pos.offset) === 0);
          if (!at(mk.start) || !at(mk.end)) warn("slur-without-note", "이음줄 시작이나 끝에 음표가 없습니다. 내보내기에서 빠집니다.", mk.id);
        }
        if (mk.kind === "text" && !mk.text.trim()) warn("empty-text", "빈 글자 기호입니다.", mk.id);
      }

      for (const v of st.voices) {
        const byMeasure = new Map<Id, VoiceEvent[]>();
        for (const e of v.events) {
          if (!measureIds.has(e.position.measureId)) {
            err("dangling-measure-ref", `없는 마디 참조: ${e.position.measureId}`, e.id);
            continue;
          }
          let len;
          try {
            len = durationLength(e.duration);
          } catch {
            err("invalid-duration", "잘못된 음길이입니다.", e.id);
            continue;
          }
          if (!gt(len, ZERO)) err("invalid-duration", "음길이는 0보다 커야 합니다.", e.id);
          if (lt(e.position.offset, ZERO)) err("negative-offset", "마디 시작 전 위치입니다.", e.id);
          const list = byMeasure.get(e.position.measureId) ?? [];
          list.push(e);
          byMeasure.set(e.position.measureId, list);

          if (e.kind === "chord") {
            if (e.notes.length === 0) err("empty-chord", "음이 없는 화음입니다. 쉼표로 바꾸세요.", e.id);
            for (const n of e.notes) {
              if (!Number.isInteger(n.pitch.alter) || n.pitch.alter < -2 || n.pitch.alter > 2) {
                err("invalid-alter", "변화량은 -2~2 범위여야 합니다.", n.id);
                continue;
              }
              const concert = toMidi(transposePitch(n.pitch, part.instrument.transposition));
              if (concert < 0 || concert > 127) err("pitch-out-of-midi", "MIDI 범위(0~127)를 벗어난 음입니다.", n.id);
              else if (part.instrument.range && (concert < part.instrument.range.lowest || concert > part.instrument.range.highest))
                warn("out-of-range", `${part.name}의 일반 음역을 벗어났습니다.`, n.id);
            }
          }
        }
        for (const [mid, list] of byMeasure) {
          const mLen = tl.measureLengths[tl.measureIndex.get(mid)!]!;
          list.sort((a, b) => cmp(a.position.offset, b.position.offset));
          for (let i = 0; i < list.length; i++) {
            const e = list[i]!;
            if (gt(eventEnd(e), mLen))
              err("measure-overflow", "음표가 마디 길이를 넘습니다.", e.id);
            const next = list[i + 1];
            if (next && gt(eventEnd(e), next.position.offset))
              err("voice-overlap", "같은 성부의 음표가 겹칩니다.", next.id);
          }
        }
      }
    }
  }
  return issues;
}

export const errorsOf = (issues: Issue[]) => issues.filter((i) => i.severity === "error");
