import * as ed from "@composer-ai/editor";
import { measureRestId } from "@composer-ai/io";
import { buildTimeline, clefAt, keySignatureAlter, pitchAtStaffPosition, writtenKeyFifths } from "@composer-ai/score-model";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { OsmdRenderer } from "../render/osmd";
import type { ScoreLayout } from "../render/types";
import { type Store, useStore } from "../store";

/**
 * 악보 화면. OSMD가 그린 SVG를 보여주고, 클릭 위치를 Score Model 객체로 되돌린다.
 * 렌더러에 의존하는 부분은 render/osmd.ts에 있고, 여기서는 ScoreLayout만 쓴다.
 */
export function ScoreView({ store }: { store: Store }) {
  const project = useStore(store, (s) => s.editor.project);
  const zoom = useStore(store, (s) => s.zoom);
  const selection = useStore(store, (s) => s.selection);
  const noteId = useStore(store, (s) => s.noteId);
  const cursor = useStore(store, (s) => s.cursor);
  const active = useStore(store, (s) => s.active);
  const host = useRef<HTMLDivElement>(null);
  const sheet = useRef<HTMLDivElement>(null);
  const renderer = useRef<OsmdRenderer | null>(null);
  const [width, setWidth] = useState(0);
  const [layout, setLayout] = useState<ScoreLayout | null>(null);
  const [error, setError] = useState<string | null>(null);

  useLayoutEffect(() => {
    const el = host.current!;
    renderer.current = new OsmdRenderer(sheet.current!);
    let t: ReturnType<typeof setTimeout> | null = null;
    const ro = new ResizeObserver(() => {
      if (t) clearTimeout(t);
      t = setTimeout(() => setWidth(Math.floor(el.clientWidth)), 150);
    });
    ro.observe(el);
    setWidth(Math.floor(el.clientWidth));
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    if (!width || !renderer.current) return;
    let cancelled = false;
    renderer.current
      .render(project, zoom)
      .then((l) => {
        if (cancelled) return;
        setLayout(l);
        setError(null);
        // 자동 시험·디버깅용 (화면 동작에는 영향 없음)
        Object.assign(window as object, { __layout: l, __layoutRevision: project.revision });
      })
      .catch((e: Error) => !cancelled && setError(`악보를 그릴 수 없습니다: ${e.message}`));
    return () => {
      cancelled = true;
    };
  }, [project, width, zoom]);

  // 선택·커서·재생 표시
  useEffect(() => {
    const root = sheet.current;
    if (!root || !layout) return;
    for (const c of ["sel", "cur", "play", "selnote"]) root.querySelectorAll(`.${c}`).forEach((e) => e.classList.remove(c));
    const mark = (id: string, cls: string) => layout.elements(id).forEach((e) => e.classList.add(cls));
    const markEvent = (eventId: string, cls: string) => {
      const loc = ed.locateEvent(project, eventId);
      if (!loc) return;
      if (loc.event.kind === "rest") mark(loc.event.id, cls);
      else for (const n of loc.event.notes) mark(n.id, cls);
    };
    for (const id of selection) markEvent(id, "sel");
    if (noteId) layout.noteHead(noteId)?.classList.add("selnote");
    if (cursor) {
      const v = ed.locateVoice(project, cursor.voiceId);
      if (v) {
        const at = v.voice.events.find(
          (e) => e.position.measureId === cursor.measureId && e.position.offset.n * cursor.offset.d === cursor.offset.n * e.position.offset.d,
        );
        if (at) markEvent(at.id, "cur");
        else if (!v.voice.events.some((e) => e.position.measureId === cursor.measureId)) mark(measureRestId(v.staff.id, cursor.measureId), "cur");
      }
    }
    for (const id of active) layout.noteHead(id)?.classList.add("play");
    for (const id of active) mark(id, "play");
  }, [layout, project, selection, noteId, cursor, active]);

  const onClick = (ev: React.MouseEvent) => {
    if (!layout) return;
    const s = store.getState();
    const h = layout.hit(ev.clientX, ev.clientY);
    if (!h) return store.clearSelection();
    const staves = project.parts.flatMap((p) => p.staves);
    const staff = staves[h.staffIndex];
    const measure = project.measures[h.measureIndex];
    if (!staff || !measure) return;
    const t = h.target;

    // 입력 모드: 오선을 누른 높이의 음을 그 박자 위치에 넣는다.
    if (s.inputMode) {
      const evId = t.kind === "note" || t.kind === "rest" ? t.eventId : t.kind === "empty" ? t.eventId : null;
      let cursor: ed.Cursor = { voiceId: staff.voices[0]!.id, measureId: measure.id, offset: { n: 0, d: 1 } };
      const loc = evId ? ed.locateEvent(project, evId) : null;
      if (loc) cursor = { voiceId: loc.voice.id, measureId: loc.event.position.measureId, offset: loc.event.position.offset };
      const tl = buildTimeline(project);
      const clef = clefAt(staff, { measureId: cursor.measureId, offset: cursor.offset }, tl).clef;
      const { step, octave } = pitchAtStaffPosition(h.staffPos, clef);
      const part = project.parts.find((p) => p.staves.includes(staff))!;
      const fifths = writtenKeyFifths(tl.keySignatureAt(tl.measureIndex.get(cursor.measureId)!).fifths, part);
      store.set({ cursor, measureId: cursor.measureId });
      store.enterPitch({ step, octave, alter: keySignatureAlter(fifths, step) }, ev.shiftKey && s.selection.length > 0);
      return;
    }

    if (t.kind === "note") {
      const loc = ed.locateEvent(project, t.eventId);
      const multi = loc?.event.kind === "chord" && loc.event.notes.length > 1;
      return store.selectEvent(t.eventId, { noteId: multi ? t.noteId : null, extend: ev.shiftKey });
    }
    if (t.kind === "rest") return store.selectEvent(t.eventId, { extend: ev.shiftKey });
    store.selectMeasureStart(staff.id, measure.id);
  };

  return (
    <div className="score-wrap" ref={host}>
      {error && <div className="banner error">{error}</div>}
      {!layout && !error && <div className="loading">악보를 그리는 중…</div>}
      <div ref={sheet} className="score" data-testid="score" onClick={onClick} />
    </div>
  );
}
