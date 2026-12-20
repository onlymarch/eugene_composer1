import { exportMusicXML } from "@composer-ai/io";
import { buildTimeline, cmp, type Id, type Project, toMidi, type VoiceEvent } from "@composer-ai/score-model";
import type { Adapter } from "./types.js";

/**
 * 후보 B: Score Model → MusicXML → OSMD(내부적으로 VexFlow 사용) → SVG.
 * OSMD는 MusicXML의 note id를 보존하지 않으므로, 마디·오선·마디 안 시간·화음 내 음높이 순위로
 * 원래 음표를 찾아 연결한다 (간접 매핑).
 */
export function createOsmdAdapter(): Adapter {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let osmd: any;
  let idToEl = new Map<Id, Element>();
  let elToId = new Map<Element, Id>();
  return {
    name: "osmd",
    async init() {},
    async render(project: Project, container: HTMLElement) {
      const { OpenSheetMusicDisplay } = await import("opensheetmusicdisplay");
      if (!osmd || osmd.__container !== container) {
        container.innerHTML = "";
        osmd = new OpenSheetMusicDisplay(container, { autoResize: false, backend: "svg", drawTitle: true, drawPartNames: true, pageFormat: "Endless" });
        osmd.__container = container;
      }
      await osmd.load(exportMusicXML(project));
      osmd.render();
      buildMapping(project);
      return { pages: 1 };
    },
    locate(noteId: Id) {
      return idToEl.get(noteId) ?? null;
    },
    identify(el: Element) {
      let cur: Element | null = el;
      while (cur) {
        const id = elToId.get(cur);
        if (id) return id;
        cur = cur.parentElement;
      }
      return null;
    },
    granularity: "event",
  };

  function buildMapping(project: Project) {
    idToEl = new Map();
    elToId = new Map();
    const tl = buildTimeline(project);
    // 우리 모델: (마디, 전역 오선 번호, 마디 내 시간) → 이벤트들
    const ours = new Map<string, VoiceEvent[]>();
    let g = 0;
    for (const part of project.parts)
      for (const st of part.staves) {
        for (const v of st.voices)
          for (const e of v.events) {
            const k = `${tl.measureIndex.get(e.position.measureId)}|${g}|${e.position.offset.n}/${e.position.offset.d}`;
            const list = ours.get(k) ?? [];
            list.push(e);
            ours.set(k, list);
          }
        g++;
      }
    const sheet = osmd.GraphicSheet;
    sheet.MeasureList.forEach((row: unknown[], mi: number) => {
      row.forEach((gm: any, staffIdx: number) => {
        if (!gm) return;
        for (const se of gm.staffEntries) {
          const ts = se.relInMeasureTimestamp;
          const k = `${mi}|${staffIdx}|${ts.Numerator}/${ts.Denominator}`;
          const candidates = ours.get(k);
          if (!candidates) continue;
          for (const gve of se.graphicalVoiceEntries) {
            for (const gn of gve.notes) {
              const el = gn.getSVGGElement?.();
              if (!el) continue;
              const src = gn.sourceNote;
              // 쉼표는 쉼표와, 음표는 음높이가 같은 이벤트와 연결
              const match = candidates.find((e) =>
                src.isRest() ? e.kind === "rest" : e.kind === "chord" && e.notes.some((n) => toMidi(n.pitch) === src.halfTone + 12),
              );
              if (!match) continue;
              const target = match.kind === "chord" ? match.notes.find((n) => toMidi(n.pitch) === src.halfTone + 12)!.id : match.id;
              if (!idToEl.has(target)) idToEl.set(target, el);
              if (!elToId.has(el)) elToId.set(el, match.kind === "chord" ? match.notes[0]!.id : match.id);
              if (match.kind === "chord") for (const n of match.notes) if (!idToEl.has(n.id)) idToEl.set(n.id, el);
            }
          }
        }
      });
    });
    void cmp;
  }
}
