import { largePiano, TEST_SCORES } from "@composer-ai/io";
import {
  createEditorState,
  execute,
  type Id,
  type Project,
  sequentialIds,
  transposePitch,
} from "@composer-ai/score-model";
import type { Adapter } from "./adapters/types.js";

/**
 * 렌더러 비교 하네스. URL: ?renderer=vexflow|osmd|verovio&score=piano8|keyTime|rhythms|chamber|large
 * 결과는 window.__result에 담기고 Playwright가 수집한다.
 */
const params = new URLSearchParams(location.search);
const rendererName = params.get("renderer") ?? "verovio";
const scoreName = params.get("score") ?? "piano8";
const RERENDERS = Number(params.get("rerenders") ?? 5);

// 렌더러별 번들 크기를 따로 재기 위해 동적 import로 분리한다.
const makers: Record<string, () => Promise<Adapter>> = {
  vexflow: async () => (await import("./adapters/vexflow-direct.js")).createVexflowAdapter(),
  osmd: async () => (await import("./adapters/osmd.js")).createOsmdAdapter(),
  verovio: async () => (await import("./adapters/verovio.js")).createVerovioAdapter(),
};

function makeScore(name: string): Project {
  const ids = sequentialIds(name);
  if (name === "large") return largePiano(Number(params.get("measures") ?? 120), ids);
  const f = TEST_SCORES[name as keyof typeof TEST_SCORES];
  if (!f) throw new Error(`unknown score ${name}`);
  return f(ids);
}

function allNotes(p: Project) {
  const out: { noteId: Id; eventId: Id }[] = [];
  for (const part of p.parts)
    for (const s of part.staves)
      for (const v of s.voices)
        for (const e of v.events) {
          if (e.kind === "chord") for (const n of e.notes) out.push({ noteId: n.id, eventId: e.id });
        }
  return out;
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;

async function run() {
  const container = document.getElementById("score")!;
  const adapter = await makers[rendererName]!();
  const result: Record<string, unknown> = { renderer: rendererName, score: scoreName };
  const errors: string[] = [];
  window.addEventListener("error", (e) => errors.push(String(e.message)));
  try {
    const project = makeScore(scoreName);
    const t0 = performance.now();
    await adapter.init();
    const t1 = performance.now();
    const info = await adapter.render(project, container);
    const t2 = performance.now();
    result.initMs = +(t1 - t0).toFixed(1);
    result.firstRenderMs = +(t2 - t1).toFixed(1);
    result.info = info;

    // 매핑 비율과 클릭 판정
    const notes = allNotes(project);
    const noteToEvent = new Map(notes.map((n) => [n.noteId, n.eventId]));
    const mapped = notes.filter((n) => adapter.locate(n.noteId));
    result.mapping = { mapped: mapped.length, total: notes.length };
    let hitOk = 0;
    let hitTried = 0;
    const misses: string[] = [];
    for (const n of notes) {
      const el = adapter.locate(n.noteId);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      // 음표머리가 있는 쪽을 누르기 위해 요소 안의 음표머리(또는 그룹 중심)를 찾는다.
      const head = el.querySelector(".notehead, .vf-notehead") ?? el;
      const hr = head.getBoundingClientRect();
      const x = hr.left + hr.width / 2;
      const y = hr.top + hr.height / 2;
      el.scrollIntoView({ block: "center" });
      const hr2 = head.getBoundingClientRect();
      const hit = document.elementFromPoint(hr2.left + hr2.width / 2, hr2.top + hr2.height / 2);
      void x;
      void y;
      hitTried++;
      const got = hit ? adapter.identify(hit) : null;
      const ok =
        adapter.granularity === "note"
          ? got === n.noteId || (got !== null && noteToEvent.get(got) === n.eventId)
          : got !== null && (noteToEvent.get(got) ?? got) === n.eventId;
      if (ok) hitOk++;
      else if (misses.length < 5) misses.push(`${n.noteId}→${got}`);
    }
    result.hitTest = { ok: hitOk, tried: hitTried, misses };
    window.scrollTo(0, 0);

    // 편집 후 다시 그리기: 매번 음표 하나를 2도 올리고 전체를 다시 그린다.
    const times: number[] = [];
    let state = createEditorState(project);
    const target = notes[Math.floor(notes.length / 2)]!;
    for (let i = 0; i < RERENDERS; i++) {
      const cur = allNotes(state.project).find((n) => n.noteId === target.noteId)!;
      const note = state.project.parts.flatMap((p) => p.staves.flatMap((s) => s.voices.flatMap((v) => v.events)))
        .flatMap((e) => (e.kind === "chord" ? e.notes : []))
        .find((x) => x.id === cur.noteId)!;
      const up = i % 2 === 0 ? { diatonic: 1, chromatic: 2 } : { diatonic: -1, chromatic: -2 };
      const r = execute(state, [{ type: "updateNote", noteId: note.id, patch: { pitch: transposePitch(note.pitch, up) } }], "edit");
      if (!r.ok) throw new Error(JSON.stringify(r.errors));
      state = r.state;
      const s0 = performance.now();
      await adapter.render(state.project, container);
      times.push(performance.now() - s0);
    }
    result.rerenderMedianMs = +median(times).toFixed(1);
    // 마지막 상태를 원래대로 되돌려 스크린샷이 원본 악보가 되게 한다.
    await adapter.render(project, container);
  } catch (e) {
    errors.push(e instanceof Error ? `${e.message}\n${e.stack}` : String(e));
  }
  result.errors = errors;
  (window as unknown as { __result: unknown }).__result = result;
  document.title = "done";
}

run();
