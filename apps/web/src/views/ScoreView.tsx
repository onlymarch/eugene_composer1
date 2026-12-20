import * as ed from "@composer-ai/editor";
import { measureRestId, parseMeasureRestId } from "@composer-ai/io";
import {
  buildTimeline,
  clefAt,
  keySignatureAlter,
  pitchAtStaffPosition,
  type Project,
  type Staff,
  writtenKeyFifths,
} from "@composer-ai/score-model";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Store, useStore } from "../store";
import { renderScore } from "../verovio";

const HIT = "g.note, g.rest, g.mRest";

/**
 * 악보 화면. Verovio가 그린 SVG를 그대로 보여주고, 클릭 위치를 Score Model 객체로 되돌린다.
 *  - 음표·쉼표: SVG 요소 id = Score Model id (MusicXML <note id>가 보존됨)
 *  - 빈 마디: 온마디 쉼표 id = "mr__오선ID__마디ID"
 *  - 그 밖의 오선 영역: 마디·오선을 그려진 순서로 찾고, 오선 줄 좌표로 음높이를 계산한다.
 */
export function ScoreView({ store }: { store: Store }) {
  const project = useStore(store, (s) => s.editor.project);
  const zoom = useStore(store, (s) => s.zoom);
  const selection = useStore(store, (s) => s.selection);
  const noteId = useStore(store, (s) => s.noteId);
  const cursor = useStore(store, (s) => s.cursor);
  const active = useStore(store, (s) => s.active);
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [svg, setSvg] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [rendering, setRendering] = useState(true);

  useLayoutEffect(() => {
    const el = host.current!;
    let t: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => setWidth(Math.floor(el.clientWidth)), 120);
    });
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!width) return;
    let cancelled = false;
    setRendering(true);
    renderScore(project, width, zoom)
      .then((html) => {
        if (cancelled) return;
        setSvg(html);
        setError(null);
      })
      .catch((e: Error) => !cancelled && setError(e.message))
      .finally(() => !cancelled && setRendering(false));
    return () => {
      cancelled = true;
    };
  }, [project, width, zoom]);

  // 선택·커서·재생 표시
  useEffect(() => {
    const root = host.current;
    if (!root) return;
    for (const c of ["sel", "cur", "play", "selnote"]) root.querySelectorAll(`.${c}`).forEach((e) => e.classList.remove(c));
    const mark = (id: string, cls: string) => root.querySelector(`[id="${CSS.escape(id)}"]`)?.classList.add(cls);
    const markEvent = (eventId: string, cls: string) => {
      const loc = ed.locateEvent(project, eventId);
      if (!loc) return;
      if (loc.event.kind === "rest") mark(loc.event.id, cls);
      else for (const n of loc.event.notes) mark(n.id, cls);
    };
    for (const id of selection) markEvent(id, "sel");
    if (noteId) mark(noteId, "selnote");
    if (cursor) {
      const v = ed.locateVoice(project, cursor.voiceId);
      if (v) {
        const at = v.voice.events.find((e) => e.position.measureId === cursor.measureId && e.position.offset.n * cursor.offset.d === cursor.offset.n * e.position.offset.d);
        if (at) markEvent(at.id, "cur");
        else if (!v.voice.events.some((e) => e.position.measureId === cursor.measureId)) mark(measureRestId(v.staff.id, cursor.measureId), "cur");
      }
    }
    for (const id of active) mark(id, "play");
  }, [svg, project, selection, noteId, cursor, active]);

  const onClick = (ev: React.MouseEvent) => {
    const root = host.current!;
    const target = ev.target as Element;
    const s = store.getState();
    const hit = (target.closest(HIT) as SVGGElement | null) ?? geometricHit(root, ev.clientX, ev.clientY);
    const staffInfo = staffAt(root, project, target, ev.clientX, ev.clientY, hit);

    // 입력 모드: 오선을 누른 높이의 음을 그 위치에 넣는다.
    if (s.inputMode && staffInfo) {
      const { staff, measureId, staffEl } = staffInfo;
      const evId = hit && !hit.classList.contains("mRest") ? eventIdOf(project, hit.id) : null;
      const voice = staff.voices[0]!;
      let cursor: ed.Cursor = { voiceId: voice.id, measureId, offset: { n: 0, d: 1 } };
      if (evId) {
        const loc = ed.locateEvent(project, evId);
        if (loc) cursor = { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: loc.event.position.offset };
      } else {
        const near = nearestEvent(staffEl, ev.clientX);
        const loc = near ? ed.locateEvent(project, eventIdOf(project, near.id) ?? "") : null;
        if (loc) cursor = { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: loc.event.position.offset };
      }
      const pos = staffPositionAtY(staffEl, ev.clientY);
      if (pos === null) return;
      const tl = buildTimeline(project);
      const clef = clefAt(staff, { measureId: cursor.measureId, offset: cursor.offset }, tl).clef;
      const { step, octave } = pitchAtStaffPosition(pos, clef);
      const part = project.parts.find((p) => p.staves.includes(staff))!;
      const fifths = writtenKeyFifths(tl.keySignatureAt(tl.measureIndex.get(cursor.measureId)!).fifths, part);
      store.set({ cursor, measureId: cursor.measureId });
      store.enterPitch({ step, octave, alter: keySignatureAlter(fifths, step) }, ev.shiftKey && s.selection.length > 0);
      return;
    }

    if (hit) {
      if (hit.classList.contains("mRest")) {
        const r = parseMeasureRestId(hit.id);
        if (r) store.selectMeasureStart(r.staffId, r.measureId);
        return;
      }
      const loc = ed.locateNote(project, hit.id);
      if (loc) return store.selectEvent(loc.event.id, { noteId: loc.event.kind === "chord" && loc.event.notes.length > 1 ? hit.id : null, extend: ev.shiftKey });
      if (ed.locateEvent(project, hit.id)) return store.selectEvent(hit.id, { extend: ev.shiftKey });
    }
    if (staffInfo) store.selectMeasureStart(staffInfo.staff.id, staffInfo.measureId);
    else store.clearSelection();
  };

  return (
    <div className="score-wrap">
      {error && <div className="banner error">{error}</div>}
      {rendering && !svg && <div className="loading">악보 엔진을 불러오는 중…</div>}
      <div ref={host} className="score" data-testid="score" onClick={onClick} dangerouslySetInnerHTML={{ __html: svg }} />
    </div>
  );
}

function eventIdOf(p: Project, elementId: string): string | null {
  const n = ed.locateNote(p, elementId);
  if (n) return n.event.id;
  return ed.locateEvent(p, elementId) ? elementId : null;
}

/** CSS pointer-events: bounding-box를 지원하지 않는 브라우저용: 요소 사각형으로 직접 찾는다. */
function geometricHit(root: Element, x: number, y: number): SVGGElement | null {
  for (const el of root.querySelectorAll<SVGGElement>(HIT)) {
    const r = el.getBoundingClientRect();
    if (x >= r.left - 2 && x <= r.right + 2 && y >= r.top - 2 && y <= r.bottom + 2) return el;
  }
  return null;
}

/** 클릭한 곳의 마디·오선. Verovio는 g.measure 안에 모든 오선(g.staff)을 위에서부터 그린다. */
function staffAt(root: Element, p: Project, target: Element, x: number, y: number, hit: Element | null) {
  let staffEl = (hit ?? target).closest("g.staff") as SVGGElement | null;
  let measureEl = staffEl?.closest("g.measure") ?? null;
  if (!staffEl) {
    // 오선 사이 빈 곳: 같은 마디 범위 안에서 세로로 가장 가까운 오선
    for (const m of root.querySelectorAll("g.measure")) {
      const r = m.getBoundingClientRect();
      if (x < r.left || x > r.right || y < r.top - 40 || y > r.bottom + 40) continue;
      let best: SVGGElement | null = null;
      let bestD = Infinity;
      for (const s of m.querySelectorAll<SVGGElement>(":scope > g.staff")) {
        const sr = staffLinesRect(s);
        if (!sr) continue;
        const d = y < sr.top ? sr.top - y : y > sr.bottom ? y - sr.bottom : 0;
        if (d < bestD) {
          bestD = d;
          best = s;
        }
      }
      if (best && bestD < 60) {
        staffEl = best;
        measureEl = m;
        break;
      }
    }
  }
  if (!staffEl || !measureEl) return null;
  const mIndex = [...root.querySelectorAll("g.measure")].indexOf(measureEl);
  const sIndex = [...measureEl.querySelectorAll(":scope > g.staff")].indexOf(staffEl);
  const staves: Staff[] = p.parts.flatMap((part) => part.staves);
  const staff = staves[sIndex];
  const measure = p.measures[mIndex];
  if (!staff || !measure) return null;
  return { staff, measureId: measure.id, staffEl };
}

function staffLinesRect(staffEl: Element) {
  const lines = [...staffEl.querySelectorAll(":scope > path")].map((l) => l.getBoundingClientRect()).filter((r) => r.width > r.height * 4);
  if (lines.length < 2) return null;
  const ys = lines.map((r) => r.top + r.height / 2);
  return { top: Math.min(...ys), bottom: Math.max(...ys), count: lines.length };
}

/** 오선 줄 좌표 → 오선 위치 (맨 아래 줄 = 0, 칸·줄마다 1). */
function staffPositionAtY(staffEl: Element, y: number): number | null {
  const r = staffLinesRect(staffEl);
  if (!r) return null;
  const half = (r.bottom - r.top) / ((r.count - 1) * 2);
  return Math.round((r.bottom - y) / half);
}

function nearestEvent(staffEl: Element, x: number): Element | null {
  let best: Element | null = null;
  let bestD = Infinity;
  for (const el of staffEl.querySelectorAll("g.layer > g.note, g.layer > g.rest, g.layer > g.chord > g.note, g.layer > g.beam g.note, g.layer > g.beam g.rest, g.layer g.tuplet g.note, g.layer g.tuplet g.rest")) {
    const r = el.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    // 클릭 지점 왼쪽에서 시작하는 이벤트 중 가장 가까운 것 = 그 박자 위치
    const d = x >= r.left - 4 ? x - cx : Infinity;
    if (Math.abs(d) < bestD) {
      bestD = Math.abs(d);
      best = el;
    }
  }
  return best;
}
