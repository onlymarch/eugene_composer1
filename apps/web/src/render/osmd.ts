import { exportMusicXML, measureRestId } from "@composer-ai/io";
import { buildTimeline, type Id, type Project, toMidi, type VoiceEvent } from "@composer-ai/score-model";
import type { Hit, ScoreLayout, StaffBox } from "./types";

/**
 * OSMD(OpenSheetMusicDisplay, BSD-3-Clause, 내부에 VexFlow 1.2 MIT 포함) 렌더러.
 * Score Model → MusicXML → OSMD → SVG.
 *
 * OSMD는 MusicXML의 <note id>를 SVG에 남기지 않는다. 그래서 그린 뒤 OSMD의 그래픽 객체를 돌며
 * (마디 번호, 오선 번호, 마디 안 시간, 음높이)로 Score Model 객체를 찾아 연결한다(간접 매핑).
 * 클릭 판정도 DOM 클래스 이름 대신 이 매핑과 요소 사각형으로 한다.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Item {
  /** Score Model ID: 음표 ID, 쉼표 이벤트 ID, 또는 온마디 쉼표 ID(mr__오선__마디). */
  id: Id;
  kind: "note" | "rest" | "mrest";
  eventId: Id | null;
  /** 음표·쉼표 묶음(기둥·꼬리·임시표 포함). 화음이면 화음 전체. */
  group: Element;
  /** 이 음 하나의 음표머리. */
  head: Element | null;
  measureIndex: number;
  staffIndex: number;
}

export class OsmdRenderer {
  private osmd: Any = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly container: HTMLElement) {}

  /** 렌더링은 한 번에 하나씩 순서대로 한다(OSMD 인스턴스는 동시에 두 번 load할 수 없다). */
  render(project: Project, zoom: number): Promise<ScoreLayout> {
    const job = this.queue.then(() => this.doRender(project, zoom));
    this.queue = job.catch(() => undefined);
    return job;
  }

  private async doRender(project: Project, zoom: number): Promise<ScoreLayout> {
    if (!this.osmd) {
      const { OpenSheetMusicDisplay } = await import("opensheetmusicdisplay");
      this.osmd = new OpenSheetMusicDisplay(this.container, {
        backend: "svg",
        autoResize: false,
        pageFormat: "Endless",
        drawTitle: false,
        drawSubtitle: false,
        drawComposer: false,
        drawLyricist: false,
        drawCredits: false,
        drawPartNames: true,
        drawPartAbbreviations: true,
        drawMeasureNumbers: true,
        // OSMD 기본값은 2마디마다 마디 번호를 작게 찍는다. 이것이 붙임줄·잇단음표 숫자처럼 보여 혼동을 준다.
        // 일반 사보 관행대로 각 줄(시스템) 첫 마디에만 번호를 붙인다.
        drawMeasureNumbersOnlyAtSystemStart: true,
        autoBeam: false,
        // 사용자가 지정한 줄바꿈(MusicXML <print new-system="yes">)을 따른다 (M3-c).
        newSystemFromXML: true,
        followCursor: false,
      });
      // 빈 마디 여러 개를 하나의 "여러 마디 쉼표"로 합치지 않는다: 편집기에서는 마디마다 눌러 선택할 수 있어야 한다.
      this.osmd.EngravingRules.RenderMultipleRestMeasures = false;
      this.osmd.EngravingRules.AutoGenerateMultipleRestMeasuresFromRestMeasures = false;
    }
    await this.osmd.load(exportMusicXML(project));
    this.osmd.zoom = zoom;
    this.osmd.render();
    return buildLayout(this.osmd, project, this.container);
  }
}

function buildLayout(osmd: Any, project: Project, container: HTMLElement): ScoreLayout {
  const tl = buildTimeline(project);
  const staves = project.parts.flatMap((p) => p.staves);
  // (마디, 오선, 시간) → 이벤트
  const ours = new Map<string, VoiceEvent[]>();
  const hasEvents = new Set<string>();
  // 성부 번호는 내보내기와 같은 규칙(오선 안 번호 n → MusicXML voice = 오선번호×4−4+n)으로 붙어 온다.
  // 키에 성부를 넣어야 두 성부가 같은 시점에 같은 음·쉼표를 가질 때 섞이지 않는다.
  const xmlVoice = new Map<Id, number>();
  // 쉼표 숨기기 성부의 쉼표. OSMD 3.0.0은 쉼표의 print-object="no"를 무시하고 그리므로 그린 뒤 감춘다.
  const hiddenRests = new Set<Id>();
  for (const part of project.parts)
    for (const st of part.staves)
      for (const v of st.voices) if (v.hideRests) for (const e of v.events) if (e.kind === "rest") hiddenRests.add(e.id);
  project.parts.forEach((part) =>
    part.staves.forEach((st, k) => {
      for (const v of st.voices) for (const e of v.events) xmlVoice.set(e.id, (k + 1) * 4 - 4 + v.number);
    }),
  );
  staves.forEach((st, si) => {
    st.voices.forEach((v, vi) => {
      for (const e of v.events) {
        const mi = tl.measureIndex.get(e.position.measureId)!;
        const k = `${mi}|${si}|${e.position.offset.n}/${e.position.offset.d}`;
        (ours.get(k) ?? ours.set(k, []).get(k)!).push(e);
        // 온마디 쉼표는 첫 성부가 비었을 때만 그려진다.
        if (vi === 0) hasEvents.add(`${mi}|${si}`);
      }
    });
  });

  const items: Item[] = [];
  const byId = new Map<Id, Item>();
  const eventGroups = new Map<Id, Element>();
  const measureEls: (Element | null)[][] = [];
  const add = (it: Item) => {
    items.push(it);
    if (!byId.has(it.id)) byId.set(it.id, it);
    if (it.eventId && !eventGroups.has(it.eventId)) eventGroups.set(it.eventId, it.group);
  };

  const list: Any[][] = osmd.GraphicSheet.MeasureList;
  list.forEach((row, mi) => {
    measureEls[mi] = [];
    row.forEach((gm, si) => {
      measureEls[mi]![si] = gm?.getSVGGElement?.() ?? null;
      if (!gm || mi >= project.measures.length || si >= staves.length) return;
      const measureId = project.measures[mi]!.id;
      for (const se of gm.staffEntries) {
        const ts = se.relInMeasureTimestamp;
        const atTime = ours.get(`${mi}|${si}|${ts.Numerator}/${ts.Denominator}`) ?? [];
        for (const gve of se.graphicalVoiceEntries) {
          const gns: Any[] = gve.notes;
          if (!gns.length) continue;
          const vid: number | undefined = gve.parentVoiceEntry?.ParentVoice?.VoiceId;
          const sameVoice = vid === undefined ? atTime : atTime.filter((e) => xmlVoice.get(e.id) === vid);
          const candidates = sameVoice.length ? sameVoice : atTime;
          const group: Element | null = gns[0].getSVGGElement?.() ?? null;
          if (!group) continue;
          if (gns[0].sourceNote.isRest()) {
            const rest = candidates.find((e) => e.kind === "rest");
            if (rest && hiddenRests.has(rest.id)) {
              (group as SVGElement).style.display = "none";
              continue;
            }
            if (rest) add({ id: rest.id, kind: "rest", eventId: rest.id, group, head: group, measureIndex: mi, staffIndex: si });
            else if (!hasEvents.has(`${mi}|${si}`))
              add({ id: measureRestId(staves[si]!.id, measureId), kind: "mrest", eventId: null, group, head: group, measureIndex: mi, staffIndex: si });
            continue;
          }
          // 화음: 음높이 낮은 순 음과, 아래(큰 y)부터 정렬한 음표머리를 짝짓는다.
          const heads = [...(gns[0].getNoteheadSVGs?.() ?? [])] as Element[];
          heads.sort((a, b) => center(b).y - center(a).y);
          const sorted = [...gns].sort((a, b) => a.sourceNote.halfTone - b.sourceNote.halfTone);
          sorted.forEach((gn, i) => {
            const midi = gn.sourceNote.halfTone + 12;
            const chord = candidates.find((e) => e.kind === "chord" && e.notes.some((n) => toMidi(n.pitch) === midi));
            if (!chord || chord.kind !== "chord") return;
            const note = chord.notes.find((n) => toMidi(n.pitch) === midi)!;
            add({ id: note.id, kind: "note", eventId: chord.id, group, head: heads.length === sorted.length ? heads[i]! : null, measureIndex: mi, staffIndex: si });
          });
        }
      }
    });
  });

  const staffBox = (mi: number, si: number): StaffBox | null => {
    const g = measureEls[mi]?.[si];
    if (!g) return null;
    const stave = g.querySelector(".vf-stave") ?? g;
    const lines = [...stave.querySelectorAll("path, line, rect")]
      .map((l) => l.getBoundingClientRect())
      .filter((r) => r.width > 20 && r.height < 3);
    if (lines.length < 2) return null;
    const ys = lines.map((r) => r.top + r.height / 2).sort((a, b) => a - b);
    const distinct = ys.filter((y, i) => i === 0 || y - ys[i - 1]! > 1);
    const top = distinct[0]!;
    const bottom = distinct[distinct.length - 1]!;
    return {
      left: Math.min(...lines.map((r) => r.left)),
      right: Math.max(...lines.map((r) => r.right)),
      top,
      bottom,
      lines: distinct.length,
      gap: (bottom - top) / Math.max(1, distinct.length - 1),
    };
  };

  const posAt = (box: StaffBox, y: number) => Math.round((box.bottom - y) / (box.gap / 2));

  const hit = (x: number, y: number): Hit | null => {
    // 1) 마디·오선 찾기: x가 마디 범위 안이고 세로로 가장 가까운 오선
    let best: { mi: number; si: number; box: StaffBox; d: number } | null = null;
    measureEls.forEach((row, mi) =>
      row.forEach((_, si) => {
        const box = staffBox(mi, si);
        if (!box || x < box.left || x > box.right) return;
        const d = y < box.top ? box.top - y : y > box.bottom ? y - box.bottom : 0;
        if (d < box.gap * 6 && (!best || d < best.d)) best = { mi, si, box, d };
      }),
    );
    if (!best) return null;
    const { mi, si, box } = best as { mi: number; si: number; box: StaffBox };
    const base = { measureIndex: mi, staffIndex: si, staffPos: posAt(box, y) };
    const here = items.filter((it) => it.measureIndex === mi && it.staffIndex === si);

    // 2) 음표·쉼표 위를 눌렀는지 (요소 사각형, 3px 여유)
    const inside = here.filter((it) => contains(it.head ?? it.group, x, y, 3) || contains(it.group, x, y, 1));
    if (inside.length) {
      // 화음이면 세로로 가장 가까운 음표머리
      const pick = inside.reduce((a, b) => (Math.abs(center(a.head ?? a.group).y - y) <= Math.abs(center(b.head ?? b.group).y - y) ? a : b));
      if (pick.kind === "mrest") return { ...base, target: { kind: "mrest" } };
      if (pick.kind === "rest") return { ...base, target: { kind: "rest", eventId: pick.eventId! } };
      return { ...base, target: { kind: "note", noteId: pick.id, eventId: pick.eventId! } };
    }
    // 3) 빈 곳: 클릭 지점에서 시작했거나 왼쪽에서 가장 가까운 이벤트 (그 박자 위치)
    let near: Item | null = null;
    let nd = Infinity;
    for (const it of here) {
      const r = it.group.getBoundingClientRect();
      if (x < r.left - 4) continue;
      const d = x - (r.left + r.width / 2);
      if (Math.abs(d) < nd) {
        nd = Math.abs(d);
        near = it;
      }
    }
    return { ...base, target: { kind: "empty", eventId: near?.eventId ?? null } };
  };

  return {
    elements: (id) => {
      const it = byId.get(id);
      if (it) return [it.kind === "note" ? it.group : it.group];
      const g = eventGroups.get(id);
      return g ? [g] : [];
    },
    noteHead: (noteId) => byId.get(noteId)?.head ?? null,
    hit,
    staffBox,
    staffPositionOf: (noteId) => {
      const it = byId.get(noteId);
      if (!it?.head) return null;
      const box = staffBox(it.measureIndex, it.staffIndex);
      return box ? (box.bottom - center(it.head).y) / (box.gap / 2) : null;
    },
    measureCount: () => measureEls.length,
    staffCount: () => measureEls[0]?.length ?? 0,
    mappedIds: () => [...byId.keys()],
    signatures: (mi) =>
      (measureEls[mi] ?? []).map((g) => ({ key: !!g?.querySelector(".vf-keysignature"), time: !!g?.querySelector(".vf-timesignature") })),
    // OSMD 내부: VexFlowMeasure.vftuplets = { 성부 ID: VexFlow Tuplet[] }. 공개 API가 아니므로 버전 변경 시 확인 필요.
    tupletCount: (mi, si) => {
      const m = list[mi]?.[si];
      const t = m?.vftuplets as Record<string, unknown[]> | undefined;
      return t ? Object.values(t).reduce((n, a) => n + (a?.length ?? 0), 0) : 0;
    },
    container,
  };
}

function center(el: Element) {
  const r = el.getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
}
function contains(el: Element, x: number, y: number, pad: number) {
  const r = el.getBoundingClientRect();
  return x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
}
