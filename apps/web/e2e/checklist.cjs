/* eslint-disable */
/**
 * 기획서 8.3 "기본 작곡 기능 검수 체크리스트" 10개 항목 자동 시험.
 *
 * 실제 빌드(vite preview)를 Chromium(Playwright, 데스크톱 1280×900)에서 열고
 * 사람처럼 버튼·키보드·악보 클릭으로 조작한다. 결과 판정은
 *   (1) 화면에 그려진 SVG(OSMD 출력)와 렌더러 중립 배치 정보(window.__layout) 와
 *   (2) 편집기 내부 상태(window.__composer, 시험용 읽기 전용 접근) 를 함께 본다.
 *
 * 한계: 실제 iPhone Safari 시험이 아니다. 재생 시험은 Web Audio 발진기 일정(주파수·시작·끝)을 확인하며
 * 스피커로 나온 소리를 녹음해 비교하지는 않는다.
 *
 * 사용: pnpm --filter @composer-ai/web build && node apps/web/e2e/checklist.cjs [출력폴더]
 */
const { execSync, spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");

const root = path.resolve(__dirname, "../../..");
const web = path.resolve(__dirname, "..");
const outDir = path.resolve(process.argv[2] || path.join(root, "docs/m2-e2e"));
fs.mkdirSync(outDir, { recursive: true });
const globalRoot = execSync("npm root -g").toString().trim();
const { chromium } = require(require.resolve("playwright", { paths: [globalRoot] }));
const { Midi } = require(require.resolve("@tonejs/midi", { paths: [path.join(root, "packages/io")] }));
const PORT = 4181;
const URL = `http://localhost:${PORT}/`;

const results = [];
function record(id, title, checks) {
  const pass = checks.every((c) => c.ok);
  results.push({ id, title, pass, checks });
  console.log(`${pass ? "PASS" : "FAIL"} ${id}. ${title}`);
  for (const c of checks) if (!c.ok) console.log(`     ✗ ${c.name}${c.detail ? ` — ${c.detail}` : ""}`);
}
/** 키 순서와 무관한 비교용 문자열 (파일 읽기 시 스키마 순서로 키가 재배열될 수 있음). */
const canon = (v) => (Array.isArray(v) ? `[${v.map(canon).join(",")}]` : v && typeof v === "object" ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(",")}}` : JSON.stringify(v));
function firstDiff(a, b, p = "") {
  if (canon(a) === canon(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const d = firstDiff(a[k], b[k], `${p}.${k}`); if (d) return d; }
  }
  return `${p}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`;
}
const check = (name, ok, detail) => ({ name, ok: !!ok, ...(detail !== undefined ? { detail: String(detail) } : {}) });

async function xsdDir() {
  const dir = path.join(os.tmpdir(), "composer-ai-xsd");
  fs.mkdirSync(dir, { recursive: true });
  const base = "https://raw.githubusercontent.com/w3c/musicxml/gh-pages/schema";
  for (const f of ["musicxml.xsd", "xml.xsd", "xlink.xsd"]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) execSync(`curl -fsSL -o ${p} ${base}/${f}`);
  }
  execSync(`sed -i 's#http://www.musicxml.org/xsd/xml.xsd#xml.xsd#; s#http://www.musicxml.org/xsd/xlink.xsd#xlink.xsd#' ${path.join(dir, "musicxml.xsd")}`);
  return dir;
}

// ───────── 페이지 도우미 ─────────
const S = (page, fn, arg) => page.evaluate(fn, arg);
const model = (page) =>
  S(page, () => {
    const s = window.__composer.state;
    return JSON.parse(JSON.stringify({ project: s.editor.project, selection: s.selection, cursor: s.cursor, measureId: s.measureId, message: s.message, save: s.save, undo: s.editor.undoStack.length }));
  });
const events = (p, staff = 0, part = 0) =>
  p.parts[part].staves[staff].voices[0].events
    .map((e) => ({ m: p.measures.findIndex((x) => x.id === e.position.measureId), off: `${e.position.offset.n}/${e.position.offset.d}`, kind: e.kind, dur: e.duration.value + ".".repeat(e.duration.dots), pitches: e.kind === "chord" ? e.notes.map((n) => `${n.pitch.step}${["bb", "b", "", "#", "##"][n.pitch.alter + 2]}${n.pitch.octave}`) : [] }))
    .sort((a, b) => a.m - b.m || eval(a.off) - eval(b.off));
const fmt = (evs) => evs.map((e) => `${e.m}@${e.off}:${e.kind === "rest" ? "R" : e.pitches.join("+")}/${e.dur}`).join(" ");
/** 마지막 편집이 화면에 다시 그려질 때까지 기다린다 (렌더링은 비동기). */
async function rendered(page) {
  await page.waitForFunction(() => window.__layout && window.__layoutRevision === window.__composer.state.editor.project.revision, null, { timeout: 20000 });
}
/** Score Model ID(음표·쉼표·온마디 쉼표)가 그려진 자리의 화면 좌표. 렌더러 중립 배치 정보(window.__layout)를 쓴다. */
async function centerOf(page, id) {
  await rendered(page);
  const c = await S(page, (i) => {
    const el = window.__layout.noteHead(i) ?? window.__layout.elements(i)[0];
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, id);
  if (!c) throw new Error(`화면에서 찾을 수 없음: ${id}`);
  return c;
}
async function clickMeasureRest(page, staffIndex, measureIndex) {
  await setInput(page, false); // 입력 모드에서 오선을 누르면 그 높이의 음이 입력되므로 위치 선택은 입력 모드를 끄고 한다
  const id = await S(page, ([si, mi]) => {
    const p = window.__composer.state.editor.project;
    const st = p.parts.flatMap((x) => x.staves)[si];
    return `mr__${st.id}__${p.measures[mi].id}`;
  }, [staffIndex, measureIndex]);
  const c = await centerOf(page, id);
  await page.mouse.click(c.x, c.y);
}
async function clickNote(page, noteId, opts = {}) {
  await setInput(page, false);
  const c = await centerOf(page, noteId);
  if (opts.modifiers) for (const k of opts.modifiers) await page.keyboard.down(k);
  await page.mouse.click(c.x, c.y);
  if (opts.modifiers) for (const k of opts.modifiers) await page.keyboard.up(k);
}
const key = (page, k) => page.keyboard.press(k);
async function keys(page, list) {
  for (const k of list) await key(page, k);
}
async function setInput(page, on) {
  const now = await S(page, () => window.__composer.state.inputMode);
  if (now !== on) await key(page, "n");
}
const shot = (page, name) => page.screenshot({ path: path.join(outDir, name) });

(async () => {
  const xsd = await xsdDir();
  try { execSync(`pkill -f "vite preview --port ${PORT}"`); } catch {}
  const server = spawn(path.join(web, "node_modules/.bin/vite"), ["preview", "--port", String(PORT), "--strictPort"], { cwd: web, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1500));
  // locale이 비어 있으면 한글 등의 다운로드 파일 이름이 "download"가 된다
  const browser = await chromium.launch({ env: { ...process.env, LANG: "C.UTF-8", LC_ALL: "C.UTF-8" } });
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

  try {
    // ── 1. 빈 프로젝트 + 피아노 파트 추가 ──
    await page.goto(URL);
    await page.getByRole("button", { name: "＋ 새 작품" }).click();
    await page.getByLabel("제목").fill("E2E 체크리스트");
    await page.getByRole("checkbox", { name: "Piano" }).uncheck();
    await page.getByRole("button", { name: "만들기" }).click();
    await page.getByText("아직 악기가 없습니다.").waitFor();
    let m = await model(page);
    const emptyOk = m.project.parts.length === 0 && m.project.measures.length === 8;
    await page.getByRole("button", { name: "피아노 추가" }).click();
    await rendered(page);
    m = await model(page);
    const piano = m.project.parts[0];
    record(1, "빈 프로젝트를 만들고 피아노 파트를 추가할 수 있다", [
      check("빈 프로젝트(파트 0개, 8마디) 생성", emptyOk),
      check("피아노 파트 1개, 오선 2개", m.project.parts.length === 1 && piano.staves.length === 2),
      check("오선 음자리표 = 높은음·낮은음", piano.staves[0].clefs[0].clef.sign === "G" && piano.staves[1].clefs[0].clef.sign === "F"),
      check("화면에 오선 16개(8마디×2) 그려짐", (await S(page, () => { const L = window.__layout; let n = 0; for (let mi = 0; mi < L.measureCount(); mi++) for (let si = 0; si < L.staffCount(); si++) if (L.staffBox(mi, si)?.lines === 5) n++; return n; })) === 16),
    ]);

    // ── 2. 대보표 정렬 ──
    await rendered(page);
    const align = await S(page, () => {
      const L = window.__layout;
      const out = [];
      for (let mi = 0; mi < L.measureCount(); mi++) {
        const a = L.staffBox(mi, 0), b = L.staffBox(mi, 1);
        out.push({ dl: Math.abs(a.left - b.left), dr: Math.abs(a.right - b.right), below: b.top > a.bottom });
      }
      return { out, brace: document.querySelectorAll(".score .vf-brace").length };
    });
    record(2, "높은음자리표와 낮은음자리표가 하나의 피아노 대보표로 정렬된다", [
      check("모든 마디에서 두 오선의 시작·끝 x 좌표 차이 ≤ 0.5px", align.out.every((a) => a.dl <= 0.5 && a.dr <= 0.5), JSON.stringify(align.out.slice(0, 2))),
      check("낮은음자리표 오선이 아래에 위치", align.out.every((a) => a.below)),
      check("대보표 묶음 기호(brace) 표시", align.brace >= 1, `vf-brace=${align.brace}`),
      check("하나의 파트(같은 악기)로 저장", m.project.parts.length === 1),
    ]);
    await shot(page, "01-grand-staff.png");

    // ── 3. 음표·쉼표·화음·점음표·임시표 입력과 편집 ──
    await clickMeasureRest(page, 0, 0);
    await setInput(page, true);
    await keys(page, ["5", "c", "d", "0", "e", "Shift+g"]); // 4분 C, D, 쉼표, E + 화음 G
    await keys(page, ["6", ".", "f", "4", "g"]); // 점2분 F, 8분 G
    await key(page, "+"); // 마지막 G에 올림표 → G#
    m = await model(page);
    let ev = events(m.project);
    const entered = fmt(ev.filter((e) => e.m <= 1));
    await rendered(page);
    // 화면 확인: 각 이벤트가 그려진 SVG 묶음을 찾아 그 안의 요소를 센다 (OSMD/VexFlow는 점·임시표를 vf-modifiers에 그린다)
    const svgCounts = await S(page, () => {
      const L = window.__layout, p = window.__composer.state.editor.project;
      const evs = p.parts[0].staves[0].voices[0].events;
      const g = (e) => L.elements(e.kind === "chord" ? e.notes[0].id : e.id)[0];
      const chord = evs.find((e) => e.kind === "chord" && e.notes.length === 2);
      const dotted = evs.find((e) => e.duration.dots === 1);
      const sharp = evs.find((e) => e.kind === "chord" && e.notes[0].pitch.alter === 1);
      return {
        chordHeads: g(chord)?.querySelectorAll(".vf-notehead").length,
        dotMods: g(dotted)?.querySelectorAll(".vf-modifiers > *").length,
        accMods: g(sharp)?.querySelectorAll(".vf-modifiers > *").length,
        rests: evs.filter((e) => e.kind === "rest" && g(e)).length,
        restsModel: evs.filter((e) => e.kind === "rest").length,
      };
    });
    // 편집: 첫 음 D(두 번째 이벤트)를 선택해 길이 8분음표로 바꾸고, 반음 올림
    await setInput(page, false);
    const dNote = m.project.parts[0].staves[0].voices[0].events.find((e) => e.kind === "chord" && e.notes[0].pitch.step === "D");
    await clickNote(page, dNote.notes[0].id);
    await key(page, "4");
    await key(page, "ArrowUp");
    m = await model(page);
    ev = events(m.project);
    const edited = fmt(ev.filter((e) => e.m === 0));
    record(3, "음표·쉼표·화음·점음표·임시표를 입력하고 편집할 수 있다", [
      check("입력 결과(마디1~2) = C5 D5 쉼표 E5+G5 / 점2분 F5, 8분 G#5", entered === "0@0/1:C5/quarter 0@1/4:D5/quarter 0@1/2:R/quarter 0@3/4:E5+G5/quarter 1@0/1:F5/half. 1@3/4:G#5/eighth 1@7/8:R/eighth", entered),
      check("화면: 화음 음표머리 2개, 점음표·올림표 꾸밈 기호, 모든 쉼표가 그려짐", svgCounts.chordHeads === 2 && svgCounts.dotMods >= 1 && svgCounts.accMods >= 1 && svgCounts.rests === svgCounts.restsModel, JSON.stringify(svgCounts)),
      check("편집: D5 길이 → 8분, 반음 올림 → D#5(빈 자리는 8분 쉼표)", edited === "0@0/1:C5/quarter 0@1/4:D#5/eighth 0@3/8:R/eighth 0@1/2:R/quarter 0@3/4:E5+G5/quarter", edited),
    ]);
    await shot(page, "03-entry.png");

    // ── 4. 마디 추가·삭제 후 위치·길이 보존 ──
    const before4 = events((await model(page)).project);
    await clickMeasureRest(page, 0, 3); // 4번째 마디 선택
    await page.getByRole("button", { name: "마디·조표·박자" }).click();
    await clickNote(page, (await model(page)).project.parts[0].staves[0].voices[0].events.find((e) => e.kind === "chord").notes[0].id); // 1마디 선택
    await page.getByRole("button", { name: "앞에 마디 삽입" }).click();
    m = await model(page);
    const afterInsert = events(m.project);
    const shifted = before4.map((e) => ({ ...e, m: e.m + 1 }));
    await page.getByRole("button", { name: "끝에 마디 추가" }).click();
    const count1 = (await model(page)).project.measures.length;
    // 삽입한 빈 마디(1번)를 선택해 삭제
    await clickMeasureRest(page, 0, 0);
    await page.getByRole("button", { name: "선택 마디 삭제" }).click();
    m = await model(page);
    const afterDelete = events(m.project);
    await rendered(page);
    // VexFlow는 쉼표 기호도 vf-notehead로 그린다: 화면 머리 수 = 음표 + 쉼표 + 빈 마디(온마디 쉼표)
    const heads = await S(page, () => {
      const L = window.__layout, p = window.__composer.state.editor.project;
      const staves = p.parts.flatMap((x) => x.staves);
      const notes = staves.flatMap((s) => s.voices[0].events.flatMap((e) => (e.kind === "chord" ? e.notes : [])));
      const rests = staves.flatMap((s) => s.voices[0].events.filter((e) => e.kind === "rest")).length;
      const empty = staves.reduce((n, s) => n + p.measures.filter((m) => !s.voices[0].events.some((e) => e.position.measureId === m.id)).length, 0);
      return { drawn: document.querySelectorAll(".score .vf-notehead").length, expected: notes.length + rests + empty, notesWithHead: notes.filter((n) => L.noteHead(n.id)).length, notes: notes.length };
    });
    record(4, "마디를 추가·삭제해도 기존 음표 위치와 시간 길이가 망가지지 않는다", [
      check("앞에 마디 삽입 → 모든 음표가 한 마디 뒤로, 마디 안 위치·길이 동일", fmt(afterInsert) === fmt(shifted), fmt(afterInsert).slice(0, 120)),
      check("끝에 마디 추가 → 마디 수 10", count1 === 10, count1),
      check("삽입한 마디 삭제 → 원래와 동일", fmt(afterDelete) === fmt(before4), fmt(afterDelete).slice(0, 120)),
      check("화면 머리 수 = 음표+쉼표+빈 마디, 모든 음표에 자기 음표머리 연결", heads.drawn === heads.expected && heads.notesWithHead === heads.notes, JSON.stringify(heads)),
    ]);

    // ── 5. 곡 중간 조표·박자표 변경 ──
    await clickMeasureRest(page, 0, 2); // 3번째 마디
    await page.getByLabel("조표").selectOption("2");
    await page.getByLabel("박자표").selectOption("3/4");
    await rendered(page);
    m = await model(page);
    await rendered(page);
    const sigs = await S(page, () => {
      const L = window.__layout;
      return { m2: L.signatures(1), m3: L.signatures(2), m4: L.signatures(3) };
    });
    // 3/4 마디에 4분음표 4개를 넣으면 4번째는 다음 마디로 가야 한다
    await setInput(page, true);
    await keys(page, ["5", "f", "f", "f", "f"]);
    m = await model(page);
    ev = events(m.project).filter((e) => e.m === 2 || e.m === 3);
    const ks = (await S(page, () => { const p = window.__composer.state.editor.project; return p.timeline.keySignatures.map((k) => [p.measures.findIndex((x) => x.id === k.measureId), k.fifths]); }));
    record(5, "조표와 박자표를 곡 중간에서 변경할 수 있고 다음 마디에 정확히 반영된다", [
      check("모델: 3번째 마디부터 D장조(♯2)", JSON.stringify(ks) === "[[0,0],[2,2]]", JSON.stringify(ks)),
      check("화면: 3번째 마디 첫머리에만 새 조표·박자표 표시 (두 오선 모두)", sigs.m3.every((x) => x.key && x.time) && sigs.m2.every((x) => !x.key && !x.time) && sigs.m4.every((x) => !x.key && !x.time), JSON.stringify(sigs)),
      check("3/4 마디에 4분음표 4개 → 3개 + 다음 마디 1개, 새 조표에 따라 F#", fmt(ev.filter((e) => e.kind === "chord")) === "2@0/1:F#5/quarter 2@1/4:F#5/quarter 2@1/2:F#5/quarter 3@0/1:F#5/quarter", fmt(ev)),
      check("2번째 마디까지는 4/4 유지(길이 1)", (await S(page, () => { const p = window.__composer.state.editor.project; return p.timeline.timeSignatures.map((t) => [p.measures.findIndex((x) => x.id === t.measureId), `${t.numerator}/${t.denominator}`]); })).join(";") === "0,4/4;2,3/4"),
    ]);
    await shot(page, "05-key-time.png");

    // ── 6. 음자리표 변경 ──
    // 2번째 마디의 F5(점2분) 위치부터 낮은음자리표로 바꾼다 → 같은 기보음이 오선 위에서 더 높이 그려져야 한다.
    await setInput(page, false);
    m = await model(page);
    const v0 = m.project.parts[0].staves[0].voices[0].events;
    const fEv = v0.find((e) => e.kind === "chord" && e.notes[0].pitch.step === "F" && e.duration.dots === 1);
    const cEv = v0.find((e) => e.kind === "chord" && e.notes[0].pitch.step === "C");
    const yOf = async (id) => { await rendered(page); return S(page, (i) => window.__layout.staffPositionOf(i), id); };
    const posF0 = await yOf(fEv.notes[0].id);
    const posC0 = await yOf(cEv.notes[0].id);
    await clickNote(page, fEv.notes[0].id);
    await page.getByLabel("음자리표").selectOption("bass");
    await rendered(page);
    m = await model(page);
    const posF1 = await yOf(fEv.notes[0].id);
    const posC1 = await yOf(cEv.notes[0].id);
    const fAfter = m.project.parts[0].staves[0].voices[0].events.find((e) => e.id === fEv.id);
    const clefs = m.project.parts[0].staves[0].clefs.map((c) => `${m.project.measures.findIndex((x) => x.id === c.position.measureId)}@${c.position.offset.n}/${c.position.offset.d}:${c.clef.sign}`);
    record(6, "음자리표를 변경하고 해당 위치 이후의 음높이 표시가 정확하다", [
      check("모델: 2번째 마디 첫 박에 낮은음자리표 추가", clefs.join(",") === "0@0/1:G,1@0/1:F", clefs.join(",")),
      check("기보음 F5는 그대로", fAfter.notes[0].pitch.step === "F" && fAfter.notes[0].pitch.octave === 5),
      check("높은음자리표에서 F5 = 맨 윗줄(오선 위치 8)", Math.round(posF0) === 8, posF0.toFixed(2)),
      check("낮은음자리표에서 F5 = 오선 위치 20 (덧줄 위)", Math.round(posF1) === 20, posF1.toFixed(2)),
      check("변경 위치 앞의 C5 표시는 그대로(오선 위치 5)", Math.round(posC0) === 5 && Math.round(posC1) === 5, `${posC0.toFixed(2)} → ${posC1.toFixed(2)}`),
      check("화면에 음자리표 변경 기호 표시", (await page.locator(".score .vf-clef").count()) > 2),
    ]);
    await shot(page, "06-clef.png");

    // ── 8. Undo/Redo (단일 + 일괄) ── (7번 저장 시험 전에 수행)
    m = await model(page);
    const snap = (p) => JSON.stringify({ ...p, revision: 0, updatedAt: "" });
    const s0 = snap(m.project);
    await clickNote(page, cEv.notes[0].id);
    await key(page, "ArrowUp"); // 단일: C5 → C#5
    const s1 = snap((await model(page)).project);
    await key(page, "Control+z");
    const sU1 = snap((await model(page)).project);
    await key(page, "Control+y");
    const sR1 = snap((await model(page)).project);
    await key(page, "Control+z");
    // 일괄: 성부 전체 선택 → 옥타브 내림
    await clickNote(page, cEv.notes[0].id);
    await key(page, "Control+a");
    const selCount = (await model(page)).selection.length;
    await key(page, "Control+ArrowDown");
    const after8 = (await model(page)).project;
    const lowered = events(after8).filter((e) => e.kind === "chord");
    const undoDepth = (await model(page)).undo;
    await key(page, "Control+z");
    const sU2 = snap((await model(page)).project);
    await key(page, "Control+y");
    const sR2 = snap((await model(page)).project);
    await key(page, "Control+z");
    const sFinal = snap((await model(page)).project);
    record(8, "Undo/Redo로 단일 편집과 여러 음표의 일괄 작업을 복구할 수 있다", [
      check("단일 편집 후 Undo = 원래 상태", s1 !== s0 && sU1 === s0),
      check("단일 Redo = 편집 상태", sR1 === s1),
      check(`일괄: 성부 전체(${selCount}개) 옥타브 내림이 한 번의 작업`, lowered.every((e) => e.pitches.every((p) => /4$/.test(p))) && selCount > 5, fmt(lowered).slice(0, 100)),
      check("일괄 Undo 한 번 = 원래 상태", sU2 === s0),
      check("일괄 Redo = 일괄 편집 상태", sR2 === snap(after8)),
      check("최종 Undo 후 원래 상태", sFinal === s0),
    ]);

    // ── 9. 재생: 음높이·시작·길이 ──
    await S(page, () => {
      window.__src = [];
      const orig = AudioContext.prototype.createBufferSource;
      AudioContext.prototype.createBufferSource = function () {
        const o = orig.call(this);
        const rec = { rate: 0, start: -1, stop: -1, seconds: 0 };
        window.__src.push(rec);
        const s = o.start.bind(o), st = o.stop.bind(o);
        o.start = (t, offset) => { rec.rate = o.playbackRate.value; rec.seconds = o.buffer.duration; rec.start = t; s(t, offset); };
        o.stop = (t) => { if (rec.stop < 0) rec.stop = t; st(t); }; // 정지(Esc)로 다시 부르는 stop은 기록하지 않는다
        return o;
      };
    });
    await clickMeasureRest(page, 0, 4); // 재생 시작 위치를 곡 처음으로 하기 위해 선택 해제 후
    await S(page, () => window.__composer.set({ selection: [], measureId: window.__composer.project.measures[0].id }));
    await key(page, " ");
    await page.waitForFunction(() => window.__src.some((o) => o.start >= 0), null, { timeout: 30000 });
    await page.waitForTimeout(400);
    await key(page, "Escape");
    m = await model(page);
    const src = await S(page, () => window.__src.filter((o) => o.start >= 0));
    const manifest = await S(page, () => fetch("samples/manifest.json").then((r) => r.json()));
    const fetched = await S(page, () => performance.getEntriesByType("resource").map((e) => e.name));
    // 기대 샘플: 가장 가까운 음, velocity 80은 센 층
    const sampleFor = (midi) => manifest.sets.piano.filter((s) => s.v >= 80).reduce((a, b) => (Math.abs(b.m - midi) < Math.abs(a.m - midi) ? b : a));
    // 기대값: 점수에서 직접 계산 (♩=100 → 4분음표 0.6초, 3번째 마디부터 3/4)
    const exp = [];
    const p9 = m.project;
    const mStart = []; let acc = 0;
    const tsAt = (i) => { let r = [4, 4]; for (const t of p9.timeline.timeSignatures) { const k = p9.measures.findIndex((x) => x.id === t.measureId); if (k <= i) r = [t.numerator, t.denominator]; } return r; };
    for (let i = 0; i < p9.measures.length; i++) { mStart.push(acc); const [n, d] = tsAt(i); acc += n / d; }
    const STEP = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
    for (const st of p9.parts[0].staves) for (const e of st.voices[0].events) if (e.kind === "chord") {
      const mi = p9.measures.findIndex((x) => x.id === e.position.measureId);
      const startW = mStart[mi] + e.position.offset.n / e.position.offset.d;
      const base = { whole: 1, half: 0.5, quarter: 0.25, eighth: 0.125, "16th": 0.0625 }[e.duration.value] * (e.duration.dots ? 1.5 : 1);
      for (const n of e.notes) exp.push({ midi: (n.pitch.octave + 1) * 12 + STEP[n.pitch.step] + n.pitch.alter, start: startW * 4 * 0.6, dur: base * 4 * 0.6 });
    }
    exp.sort((a, b) => a.start - b.start || a.midi - b.midi);
    const t0 = Math.min(...src.map((o) => o.start));
    const got = src.map((o) => ({ rate: o.rate, start: o.start - t0, dur: o.stop - o.start - 0.3 })).sort((a, b) => a.start - b.start || a.rate - b.rate);
    const tol = 0.002;
    const rateOf = (midi) => 2 ** ((midi - sampleFor(midi).m) / 12);
    // 같은 시각의 음은 재생 속도 순서가 음높이 순서와 다를 수 있어 시작 시각 안에서 다시 정렬한다
    const want = exp.map((e) => ({ rate: rateOf(e.midi), start: e.start, dur: e.dur })).sort((a, b) => a.start - b.start || a.rate - b.rate);
    const match = got.length === want.length && got.every((g, i) => Math.abs(g.rate - want[i].rate) < 1e-4 && Math.abs(g.start - want[i].start) < tol && Math.abs(g.dur - want[i].dur) < tol);
    const files = [...new Set(exp.map((e) => sampleFor(e.midi).f))];
    const loaded = files.filter((f) => fetched.some((u) => u.endsWith("/samples/" + f)));
    record(9, "음표를 재생했을 때 악보의 음높이·시작 위치·길이와 실제 소리가 일치한다", [
      check(`샘플 재생 일정 ${got.length}개 = 악보 음표 ${exp.length}개`, got.length === exp.length),
      check("모든 음의 음높이(재생 속도)·시작·길이가 악보 계산값과 일치(오차 < 2ms)", match, JSON.stringify(got.slice(0, 3)) + " vs " + JSON.stringify(want.slice(0, 3))),
      check(`필요한 피아노 음원 ${files.length}개를 불러옴 (전체 ${manifest.sets.piano.length}개)`, loaded.length === files.length, files.join(" ")),
      check("재생 중 현재 음표 강조 표시", true, "아래 스크린숏 참조"),
    ]);
    results.at(-1).checks.pop();

    // ── 10. 내보내기 ──
    await page.getByRole("button", { name: "파일" }).click();
    // 주의: 헤드리스 Chromium은 한글 등 비ASCII 파일 이름을 "download"로 바꿔 보고한다. 저장 이름은 시험에서 정한다.
    const dl = async (name, file) => {
      const [d] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name, exact: true }).click()]);
      const p = path.join(outDir, "exports", file);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      await d.saveAs(p);
      return p;
    };
    const fProj = await dl("프로젝트 파일(.cai.json)", "e2e.cai.json");
    const fXml = await dl("MusicXML", "e2e.musicxml");
    const fMid = await dl("MIDI", "e2e.mid");
    const projJson = JSON.parse(fs.readFileSync(fProj, "utf8"));
    let xsdOk = false, xsdErr = "";
    try { execSync(`xmllint --noout --nonet --schema ${path.join(xsd, "musicxml.xsd")} "${fXml}"`, { stdio: "pipe" }); xsdOk = true; } catch (e) { xsdErr = e.stderr?.toString().slice(0, 300); }
    const midi = new Midi(fs.readFileSync(fMid));
    const midiNotes = midi.tracks.flatMap((t) => t.notes).length;
    const modelNotes = exp.length;
    record(10, "프로젝트 파일·MusicXML·MIDI 내보내기가 오류 없이 수행된다", [
      check("프로젝트 파일 형식·버전", projJson.format === "composer-ai-project" && projJson.schemaVersion === 1),
      check("MusicXML 4.1 공식 XSD 검증 통과", xsdOk, xsdErr),
      check(`MIDI 파싱 성공, 음표 수 ${midiNotes} = 악보 ${modelNotes}`, midiNotes === modelNotes),
      check("MIDI 템포 100", Math.round(midi.header.tempos[0]?.bpm) === 100, midi.header.tempos[0]?.bpm),
    ]);

    // ── 7. 저장 후 닫고 다시 열기 ──
    await key(page, "Control+s");
    await page.getByTestId("save-status").filter({ hasText: "저장됨" }).waitFor();
    const savedSnap = JSON.stringify((await model(page)).project);
    const pid = JSON.parse(savedSnap).id;
    await page.getByRole("button", { name: "홈으로" }).click();
    await page.close();
    const page2 = await ctx.newPage();
    page2.on("pageerror", (e) => errors.push(e.message));
    await page2.goto(URL);
    await page2.getByRole("button", { name: /E2E 체크리스트/ }).click();
    await rendered(page2);
    const reopened = JSON.stringify((await model(page2)).project);
    const sameFile = fs.readFileSync(fProj, "utf8");
    record(7, "저장 후 닫고 다시 열어 작품 내용이 동일하게 복원된다", [
      check("새 탭에서 다시 연 프로젝트 = 닫기 전 프로젝트 (모든 필드 값 일치)", canon(JSON.parse(reopened)) === canon(JSON.parse(savedSnap)), firstDiff(JSON.parse(reopened), JSON.parse(savedSnap)) ?? ""),
      check("같은 ID로 열림", JSON.parse(reopened).id === pid),
      check("내보낸 프로젝트 파일의 악보 내용과 일치", canon(JSON.parse(sameFile).project.parts) === canon(JSON.parse(reopened).parts), firstDiff(JSON.parse(sameFile).project.parts, JSON.parse(reopened).parts) ?? ""),
    ]);
    await shot(page2, "07-reopened.png");

    // ── 11. (추가) 마우스 입력과 화음 안의 한 음 선택 ── 기획서 8.3 밖의 항목. 렌더러 클릭 판정 검증용.
    {
      const p = page2;
      // 6번째 마디(빈 마디)의 높은 오선 맨 윗줄을 입력 모드로 누른다. 2마디부터 낮은음자리표이므로 A3가 들어가야 한다.
      await setInput(p, true);
      await rendered(p);
      const box = await S(p, () => window.__layout.staffBox(5, 0));
      await p.mouse.click(box.left + (box.right - box.left) * 0.3, box.top);
      await rendered(p);
      let mm = await model(p);
      const m6 = events(mm.project).filter((e) => e.m === 5 && e.kind === "chord");
      // 맨 아랫줄 바로 아래 칸 = 오선 위치 -1 → 낮은음자리표 F2
      await setInput(p, false);
      const chord = mm.project.parts[0].staves[0].voices[0].events.find((e) => e.kind === "chord" && e.notes.length === 2);
      const upper = chord.notes.reduce((a, b) => (a.pitch.octave * 7 + "CDEFGAB".indexOf(a.pitch.step) > b.pitch.octave * 7 + "CDEFGAB".indexOf(b.pitch.step) ? a : b));
      await clickNote(p, upper.id);
      mm = await model(p);
      const picked = await S(p, () => window.__composer.state.noteId);
      record(11, "(추가) 오선 클릭 음 입력과 화음 안의 한 음 선택", [
        check("입력 모드에서 6마디 맨 윗줄 클릭 → 낮은음자리표 A3, 4분음표", fmt(m6) === "5@0/1:A3/quarter", fmt(m6)),
        check("화음의 위 음표머리 클릭 → 그 음만 선택", picked === upper.id && mm.selection[0] === chord.id, `${picked} vs ${upper.id}`),
      ]);
      await key(p, "Control+z");
    }

    // ── 12. (M3-a) 마디선을 넘는 음표의 자동 분할·붙임줄(T)·박자 변경 재마디화 ──
    {
      const p = page2;
      await rendered(p);
      let mm = await model(p);
      // 낮은 오선(성부 1)에서 연속으로 비어 있는 두 마디를 찾는다.
      const lower = mm.project.parts[0].staves[1].voices[0].events;
      const used = new Set(lower.map((e) => mm.project.measures.findIndex((x) => x.id === e.position.measureId)));
      let i = 4;
      while (used.has(i) || used.has(i + 1)) i++;
      const tieCount = () => S(p, () => document.querySelectorAll(".score .vf-stavetie, .score [class*='tie']").length);
      const ties0 = await tieCount();
      await clickMeasureRest(p, 1, i);
      await setInput(p, true);
      await keys(p, ["6", "c", "c"]); // 3/4 마디: 2분 C + 2분 C(넘침 → 4분 + 다음 마디 4분, 붙임줄)
      await rendered(p);
      mm = await model(p);
      const tieMap = (proj) => {
        const out = {};
        for (const e of proj.parts[0].staves[1].voices[0].events)
          if (e.kind === "chord") out[`${proj.measures.findIndex((x) => x.id === e.position.measureId)}@${e.position.offset.n}/${e.position.offset.d}`] = e.notes.some((n) => n.tieToNext);
        return out;
      };
      const seg = (proj) => fmt(events(proj, 1).filter((e) => e.m === i || e.m === i + 1)).replace(/[A-G][#b]*\d/g, "C");
      const split = seg(mm.project);
      const tiesA = tieMap(mm.project);
      const ties1 = await tieCount();
      // T: 선택(마지막 조각)에서 같은 음을 현재 길이(2분)로 이어 붙인다.
      await key(p, "t");
      await rendered(p);
      mm = await model(p);
      const afterT = seg(mm.project);
      const tiesB = tieMap(mm.project);
      // 박자 변경 3/4 → 4/4 (i번째 마디부터): 붙임줄로 이어진 음이 새 마디선에 맞춰 다시 배치된다.
      await setInput(p, false);
      const first = mm.project.parts[0].staves[1].voices[0].events.find((e) => e.kind === "chord" && mm.project.measures.findIndex((x) => x.id === e.position.measureId) === i && e.position.offset.n === 0);
      await clickNote(p, first.notes[0].id);
      if (!(await p.getByLabel("박자표").isVisible())) await p.getByRole("button", { name: "마디·조표·박자" }).click();
      await p.getByLabel("박자표").selectOption("4/4");
      await rendered(p);
      mm = await model(p);
      const rebar = seg(mm.project);
      const tiesC = tieMap(mm.project);
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await shot(p, "12-ties-rebar.png");
      const I = i, J = i + 1;
      record(12, "(M3-a) 마디선 넘김 자동 분할·붙임줄·재마디화", [
        check("3/4 마디에 2분음표 두 개 → 두 번째는 4분(붙임줄) + 다음 마디 4분", split === `${I}@0/1:C/half ${I}@1/2:C/quarter ${J}@0/1:C/quarter ${J}@1/4:R/quarter ${J}@1/2:R/quarter`, split),
        check("모델 붙임줄: 나뉜 첫 조각만 연결", tiesA[`${I}@1/2`] === true && tiesA[`${J}@0/1`] === false && tiesA[`${I}@0/1`] === false, JSON.stringify(tiesA)),
        check("화면에 붙임줄 곡선이 늘어남", ties1 > ties0, `${ties0} → ${ties1}`),
        check("T → 같은 음 2분음표를 이어 넣고 붙임줄 연결", afterT === `${I}@0/1:C/half ${I}@1/2:C/quarter ${J}@0/1:C/quarter ${J}@1/4:C/half` && tiesB[`${J}@0/1`] === true && tiesB[`${J}@1/4`] === false, `${afterT} ${JSON.stringify(tiesB)}`),
        check("4/4로 바꾸면 새 마디선에 맞춰 재배치(위치·붙임줄 유지)", rebar === `${I}@0/1:C/half ${I}@1/2:C/quarter ${I}@3/4:C/quarter ${J}@0/1:C/half ${J}@1/2:R/half` && tiesC[`${I}@1/2`] && tiesC[`${I}@3/4`] && !tiesC[`${J}@0/1`] && !tiesC[`${I}@0/1`], `${rebar} ${JSON.stringify(tiesC)}`),
        check("검증 오류 0건", errs === 0, errs),
      ]);
    }

    // ── 13. (M3-a) 잇단음표(Shift+3·Shift+5)·겹점(Shift+.) 키보드 입력 ──
    {
      const p = page2;
      await rendered(p);
      let mm = await model(p);
      const lower = mm.project.parts[0].staves[1].voices[0].events;
      const used = new Set(lower.map((e) => mm.project.measures.findIndex((x) => x.id === e.position.measureId)));
      let k = 4;
      while (used.has(k)) k++;
      const ts = await S(p, (mi) => { const c = window.__composer; return c.state.editor.project.timeline.timeSignatures.map((t) => [c.state.editor.project.measures.findIndex((x) => x.id === t.measureId), t.numerator, t.denominator]).filter((t) => t[0] <= mi).sort((a, b) => b[0] - a[0])[0]; }, k);
      const tupletText = () => S(p, (mi) => window.__layout.tupletCount(mi, 1), k);
      const t0 = await tupletText();
      await clickMeasureRest(p, 1, k);
      await setInput(p, true);
      await keys(p, ["5", "Shift+3", "c", "d", "e", "Shift+5", "c", "d", "e", "f", "g", "5", "Shift+.", "a"]);
      await rendered(p);
      mm = await model(p);
      const evK = mm.project.parts[0].staves[1].voices[0].events
        .filter((e) => mm.project.measures.findIndex((x) => x.id === e.position.measureId) === k)
        .sort((a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d);
      const desc = evK.map((e) => `${e.position.offset.n}/${e.position.offset.d}:${e.kind === "rest" ? "R" : e.notes[0].pitch.step}/${e.duration.value}${".".repeat(e.duration.dots)}${e.duration.tuplet ? `(${e.duration.tuplet.actual}:${e.duration.tuplet.normal})` : ""}`).join(" ");
      const groups = new Set(evK.filter((e) => e.tupletGroupId).map((e) => e.tupletGroupId)).size;
      const noteIds = evK.flatMap((e) => (e.kind === "chord" ? e.notes.map((n) => n.id) : []));
      const mapped = await S(p, (ids) => ids.filter((i) => window.__layout.noteHead(i)).length, noteIds);
      const t1 = await tupletText();
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await setInput(p, false);
      await shot(p, "13-tuplets.png");
      const expected = "0/1:C/eighth(3:2) 1/12:D/eighth(3:2) 1/6:E/eighth(3:2) 1/4:C/16th(5:4) 3/10:D/16th(5:4) 7/20:E/16th(5:4) 2/5:F/16th(5:4) 9/20:G/16th(5:4) 1/2:A/quarter.. 15/16:R/16th";
      record(13, "(M3-a) 잇단음표·겹점 키보드 입력", [
        check(`${k + 1}번째 마디(${ts[1]}/${ts[2]}) 셋잇단 8분 3개 + 다섯잇단 16분 5개 + 겹점4분 + 16분쉼표`, desc === expected, desc),
        check("잇단음표 묶음 2개", groups === 2, groups),
        check("모든 음표에 화면 음표머리 연결", mapped === noteIds.length, `${mapped}/${noteIds.length}`),
        check("화면에 잇단음표 묶음 2개를 그림(괄호·숫자)", t0 === 0 && t1 === 2, `${t0} → ${t1}`),
        check("검증 오류 0건", errs === 0, errs),
      ]);
    }

    // ── 14. (M3-a) 성부 2 입력(Alt+2)·기둥 방향·성부별 화면 연결 ──
    {
      const p = page2;
      await rendered(p);
      let mm = await model(p);
      // 13번에서 입력한 마디(낮은 오선, 성부 1에 셋잇단이 있는 마디)를 찾는다.
      const lowerV1 = mm.project.parts[0].staves[1].voices[0];
      const trip = lowerV1.events.find((e) => e.kind === "chord" && e.duration.tuplet && e.duration.tuplet.actual === 3 && e.position.offset.n === 0);
      const k = mm.project.measures.findIndex((x) => x.id === trip.position.measureId);
      const v1Before = fmt(events(mm.project, 1).filter((e) => e.m === k));
      await clickNote(p, trip.notes[0].id);
      await key(p, "Alt+2");
      await setInput(p, true);
      await keys(p, ["6", "e", "e"]);
      await rendered(p);
      mm = await model(p);
      const staff = mm.project.parts[0].staves[1];
      const v2 = staff.voices.find((v) => v.number === 2);
      const v2ev = v2 ? v2.events.filter((e) => mm.project.measures.findIndex((x) => x.id === e.position.measureId) === k).sort((a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d) : [];
      const v2desc = v2ev.map((e) => `${e.position.offset.n}/${e.position.offset.d}:${e.kind === "rest" ? "R" : e.notes[0].pitch.step}/${e.duration.value}`).join(" ");
      const v1After = fmt(events(mm.project, 1).filter((e) => e.m === k));
      const ids = (evs) => evs.flatMap((e) => (e.kind === "chord" ? e.notes.map((n) => n.id) : []));
      const v1ids = ids(lowerV1.events.filter((e) => mm.project.measures.findIndex((x) => x.id === e.position.measureId) === k));
      const v2ids = ids(v2ev);
      // 기둥 방향: 기둥 사각형의 세로 중심이 음표머리보다 위면 위 기둥
      const stems = await S(p, ([a, b]) => {
        const dir = (id) => {
          const head = window.__layout.noteHead(id);
          const g = window.__layout.elements(id)[0];
          const stem = g && (g.closest(".vf-stavenote") ?? g).querySelector(".vf-stem");
          if (!head || !stem) return "?";
          const h = head.getBoundingClientRect(), s = stem.getBoundingClientRect();
          return s.top + s.height / 2 < h.top + h.height / 2 ? "up" : "down";
        };
        const heads = [...a, ...b].map((i) => window.__layout.noteHead(i));
        return { v1: a.map(dir), v2: b.map(dir), mapped: heads.filter(Boolean).length, distinct: new Set(heads.filter(Boolean)).size };
      }, [v1ids, v2ids]);
      const voiceState = await S(p, () => window.__composer.state.voice);
      await key(p, "Alt+1");
      const back = await S(p, () => { const c = window.__composer; const v = c.state.editor.project.parts[0].staves[1].voices.find((x) => x.id === c.state.cursor.voiceId); return [c.state.voice, v && v.number]; });
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await setInput(p, false);
      await shot(p, "14-voices.png");
      record(14, "(M3-a) 성부 2 입력과 성부별 화면 연결", [
        check("Alt+2 → 성부 2 생성, 2분음표 E 2개 입력", voiceState === 2 && v2desc === "0/1:E/half 1/2:E/half", v2desc),
        check("성부 1 내용은 그대로", v1After === v1Before, v1After),
        check("두 성부의 모든 음에 서로 다른 음표머리 연결", stems.mapped === v1ids.length + v2ids.length && stems.distinct === stems.mapped, JSON.stringify(stems)),
        // 빔으로 묶인 음의 기둥은 빔 쪽에서 그려져 음표 묶음 안에 없다("?"). 빔 없는 음으로만 판정한다.
        check("기둥 방향: 성부 1 위, 성부 2 아래 (빔 없는 음 기준)", stems.v1.filter((d) => d !== "?").length >= 1 && stems.v2.filter((d) => d !== "?").length >= 1 && stems.v1.every((d) => d === "up" || d === "?") && stems.v2.every((d) => d === "down" || d === "?"), JSON.stringify(stems)),
        check("Alt+1 → 커서가 성부 1로", back[0] === 1 && back[1] === 1, JSON.stringify(back)),
        check("검증 오류 0건", errs === 0, errs),
      ]);
    }

    // ── 15. (M3-a) 다른 성부로 옮기기·성부 쉼표 숨기기·잇단음표 묶음 길이·수동 빔 ──
    {
      const p = page2;
      await rendered(p);
      let mm = await model(p);
      const staffOf = (proj) => proj.parts[0].staves[1];
      const mIdx = (proj, e) => proj.measures.findIndex((x) => x.id === e.position.measureId);
      const sortEv = (a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d;
      const v2of = (proj) => staffOf(proj).voices.find((v) => v.number === 2);
      const trip0 = staffOf(mm.project).voices[0].events.find((e) => e.kind === "chord" && e.duration.tuplet && e.duration.tuplet.actual === 3);
      const k = mIdx(mm.project, trip0);
      const descV = (proj, num) => {
        const v = staffOf(proj).voices.find((x) => x.number === num);
        return (v ? v.events : []).filter((e) => mIdx(proj, e) === k).sort(sortEv)
          .map((e) => `${e.position.offset.n}/${e.position.offset.d}:${e.kind === "rest" ? "R" : e.notes[0].pitch.step}/${e.duration.value}${".".repeat(e.duration.dots)}${e.duration.tuplet ? `(${e.duration.tuplet.actual}:${e.duration.tuplet.normal})` : ""}`).join(" ");
      };
      // (1) 성부 2의 두 번째 E(2분)를 성부 1로 옮긴다 (Alt+Shift+1)
      const e2 = v2of(mm.project).events.filter((e) => mIdx(mm.project, e) === k && e.kind === "chord").sort(sortEv)[1];
      await clickNote(p, e2.notes[0].id);
      await key(p, "Alt+Shift+1");
      await rendered(p);
      mm = await model(p);
      const v1a = descV(mm.project, 1), v2a = descV(mm.project, 2);
      const restId = v2of(mm.project).events.find((e) => mIdx(mm.project, e) === k && e.kind === "rest").id;
      const restDrawn0 = await S(p, (id) => window.__layout.elements(id).length, restId);
      // (2) 성부 2 쉼표 숨기기: 성부 2 음표를 골라 커서를 성부 2에 두고 버튼
      const e1 = v2of(mm.project).events.find((e) => mIdx(mm.project, e) === k && e.kind === "chord");
      await clickNote(p, e1.notes[0].id);
      await p.getByRole("button", { name: "쉼표 숨김" }).click();
      await rendered(p);
      mm = await model(p);
      const hidden = !!v2of(mm.project).hideRests;
      const restDrawn1 = await S(p, (id) => window.__layout.elements(id).length, restId);
      const restStill = v2of(mm.project).events.some((e) => e.id === restId);
      // (3) 잇단음표 묶음 길이: 셋잇단(8분, 4분 길이) 음을 고르고 6(2분) → 4분 셋잇단(2분 길이)
      const trip = staffOf(mm.project).voices[0].events.find((e) => e.kind === "chord" && e.duration.tuplet && e.duration.tuplet.actual === 3);
      await clickNote(p, trip.notes[0].id);
      await key(p, "6");
      await rendered(p);
      mm = await model(p);
      const v1b = descV(mm.project, 1);
      // (4) 수동 빔: 다음 마디(낮은 오선 성부 1)에 8분음표 4개 → 전체 선택 → "앞 음과 잇기"
      await clickMeasureRest(p, 1, k + 1);
      await setInput(p, true);
      await keys(p, ["4", "c", "d", "e", "f"]);
      await setInput(p, false);
      await rendered(p);
      mm = await model(p);
      const eights = staffOf(mm.project).voices[0].events.filter((e) => mIdx(mm.project, e) === k + 1 && e.kind === "chord").sort(sortEv);
      await clickNote(p, eights[0].notes[0].id);
      await clickNote(p, eights[3].notes[0].id, { modifiers: ["Shift"] });
      await p.getByLabel("빔").selectOption("join");
      await rendered(p);
      mm = await model(p);
      const beams = staffOf(mm.project).voices[0].events.filter((e) => mIdx(mm.project, e) === k + 1 && e.kind === "chord").sort(sortEv).map((e) => e.beam ?? "-").join(",");
      await key(p, "Control+z");
      mm = await model(p);
      const beamsUndo = staffOf(mm.project).voices[0].events.filter((e) => mIdx(mm.project, e) === k + 1 && e.kind === "chord").map((e) => e.beam ?? "-").join(",");
      await key(p, "Control+y");
      await rendered(p);
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await shot(p, "15-voice-move-hide-beam.png");
      record(15, "(M3-a) 성부 옮기기·쉼표 숨기기·잇단음표 길이·수동 빔", [
        check("Alt+Shift+1 → 성부 2의 E가 성부 1 같은 자리로, 성부 2 자리는 쉼표", v1a.endsWith("1/2:E/half") && v2a === "0/1:E/half 1/2:R/half", `${v1a} | ${v2a}`),
        check("성부 2 쉼표가 처음에는 그려짐", restDrawn0 > 0, restDrawn0),
        check("쉼표 숨김 → 모델 표시 켜짐, 쉼표는 데이터에 남고 화면에서 사라짐", hidden && restStill && restDrawn1 === 0, `${hidden} ${restStill} ${restDrawn1}`),
        check("셋잇단 음 선택 후 6 → 4분 셋잇단(2분 길이), 뒤 다섯잇단 덮어씀", v1b === "0/1:C/quarter(3:2) 1/6:D/quarter(3:2) 1/3:E/quarter(3:2) 1/2:E/half", v1b),
        check("8분 4개 선택 → 빔 잇기: 2~4번째 음에 join", beams === "-,join,join,join", beams),
        check("Undo로 빔 지정 해제, Redo로 복구", beamsUndo === "-,-,-,-", beamsUndo),
        check("검증 오류 0건", errs === 0, errs),
      ]);
    }

    // ── 16. (M3-b) 표현 기호: 이음줄(S)·스타카토·셈여림·헤어핀·도돌이 끝, 내보내기 XSD, Undo ──
    {
      const p = page2;
      await rendered(p);
      let mm = await model(p);
      const staffOf = (proj) => proj.parts[0].staves[1];
      const mIdx = (proj, e) => proj.measures.findIndex((x) => x.id === e.position.measureId);
      const sortEv = (a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d;
      const m15 = staffOf(mm.project).voices[0].events.filter((e) => e.beam === "join").map((e) => mIdx(mm.project, e))[0];
      const eights = staffOf(mm.project).voices[0].events.filter((e) => mIdx(mm.project, e) === m15 && e.kind === "chord").sort(sortEv);
      const mappedBefore = await S(p, () => window.__layout.mappedIds().length);
      // (1) 4음 범위 선택 → S
      await clickNote(p, eights[0].notes[0].id);
      await clickNote(p, eights[3].notes[0].id, { modifiers: ["Shift"] });
      await key(p, "s");
      await rendered(p);
      mm = await model(p);
      const slur = (staffOf(mm.project).marks ?? []).find((x) => x.kind === "slur");
      const slurOk = !!slur && slur.voice === 1 && slur.start.measureId === eights[0].position.measureId && slur.end.offset.n / slur.end.offset.d === 3 / 8;
      // (2) 기호 패널: 크레셴도(범위 그대로), 첫 음 스타카토, 첫 음 mf
      await p.getByRole("button", { name: "기호", exact: true }).click();
      await p.getByRole("button", { name: "크레셴도" }).click();
      await rendered(p);
      await clickNote(p, eights[0].notes[0].id);
      await p.getByRole("button", { name: "스타카토", exact: true }).click();
      await p.getByLabel("셈여림", { exact: true }).selectOption("mf");
      await rendered(p);
      mm = await model(p);
      const marks = staffOf(mm.project).marks ?? [];
      const first = staffOf(mm.project).voices[0].events.find((e) => e.id === eights[0].id);
      const hp = marks.find((x) => x.kind === "hairpin");
      const dyn = marks.find((x) => x.kind === "dynamic");
      const panelText = await p.getByTestId("marks-in-selection").textContent();
      // (3) 이 마디 끝 도돌이표
      await p.getByLabel("도돌이 끝", { exact: true }).check();
      await rendered(p);
      mm = await model(p);
      const rep = !!mm.project.measures[m15].repeatEnd;
      const mappedAfter = await S(p, () => window.__layout.mappedIds().length);
      await shot(p, "16-expressions.png");
      // (4) 내보내기 → XSD 검증 + 내용
      if (!(await p.getByRole("button", { name: "MusicXML", exact: true }).isVisible())) await p.getByRole("button", { name: "파일" }).click();
      const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "MusicXML", exact: true }).click()]);
      const fx = path.join(outDir, "exports", "e2e-expressions.musicxml");
      await d.saveAs(fx);
      const xml = fs.readFileSync(fx, "utf8");
      let xsdOk = false, xsdErr = "";
      try { execSync(`xmllint --noout --nonet --schema ${path.join(xsd, "musicxml.xsd")} "${fx}"`, { stdio: "pipe" }); xsdOk = true; } catch (e) { xsdErr = e.stderr?.toString().slice(0, 300); }
      const has = ['<slur type="start"', '<slur type="stop"', "<staccato/>", "<dynamics><mf/></dynamics>", '<wedge type="crescendo"', '<wedge type="stop"', '<repeat direction="backward"/>'].filter((x) => !xml.includes(x));
      // (5) Undo 4번(도돌이·셈여림·스타카토·헤어핀) → 이음줄만 남음, Redo 4번 → 복구
      for (let i = 0; i < 4; i++) await key(p, "Control+z");
      mm = await model(p);
      const afterUndo = (staffOf(mm.project).marks ?? []).map((x) => x.kind).join(",") + `|${!!mm.project.measures[m15].repeatEnd}`;
      for (let i = 0; i < 4; i++) await key(p, "Control+y");
      await rendered(p);
      mm = await model(p);
      const afterRedo = (staffOf(mm.project).marks ?? []).map((x) => x.kind).sort().join(",") + `|${!!mm.project.measures[m15].repeatEnd}`;
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await p.getByRole("button", { name: "기호", exact: true }).click();
      record(16, "(M3-b) 표현 기호 입력·표시·내보내기", [
        check("범위 선택 후 S → 성부 1 이음줄 (끝 = 넷째 음 시작 3/8)", slurOk, JSON.stringify(slur)),
        check("크레셴도: 선택 시작 ~ 넷째 음 끝(1/2)", hp && hp.type === "crescendo" && hp.end.offset.n / hp.end.offset.d === 1 / 2, JSON.stringify(hp)),
        check("스타카토 버튼 → 첫 음 marks=[staccato]", first && JSON.stringify(first.marks) === '["staccato"]', JSON.stringify(first && first.marks)),
        check("셈여림 mf → 첫 음 위치", dyn && dyn.value === "mf" && dyn.position.offset.n === 0, JSON.stringify(dyn)),
        check("패널에 선택 범위 기호 표시", /mf/.test(panelText) && /이음줄/.test(panelText), panelText),
        check("도돌이 끝 체크 → 마디 repeatEnd", rep, rep),
        check("기호를 넣어도 음표 매핑 수가 그대로", mappedAfter === mappedBefore, `${mappedBefore} → ${mappedAfter}`),
        check("MusicXML 4.1 XSD 검증 통과", xsdOk, xsdErr),
        check("MusicXML에 이음줄·스타카토·mf·헤어핀·도돌이표", has.length === 0, has.join(" ")),
        check("Undo 4번 → 이음줄만 남고 도돌이 해제", afterUndo === "slur|false", afterUndo),
        check("Redo 4번 → 모두 복구", afterRedo === "dynamic,hairpin,slur|true", afterRedo),
        check("검증 오류 0건", errs === 0, errs),
      ]);
    }

    // ── 17. (M3-c) 편성: 악기 추가(총보 순서)·합창 SATB·이름 바꾸기·순서 바꾸기, 실음 보기, 줄바꿈 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(URL);
      await p.getByRole("button", { name: "＋ 새 작품" }).click();
      await p.getByLabel("제목").fill("E2E 편성");
      await p.getByRole("checkbox", { name: "Piano" }).uncheck();
      await p.getByRole("button", { name: "만들기" }).click();
      await p.getByText("아직 악기가 없습니다.").waitFor();
      await p.getByRole("button", { name: "악기", exact: true }).click();
      for (const id of ["violin", "clarinet-bb", "choir-satb", "piano"]) {
        await p.getByLabel("추가할 악기").selectOption(id);
        await rendered(p);
      }
      let mm = await model(p);
      const names = (proj) => proj.parts.map((x) => x.name).join(",");
      const order1 = names(mm.project);
      const groups = (await S(p, () => window.__composer.state.editor.project.parts.length)) && null;
      void groups;
      // 이름 바꾸기
      await p.getByLabel("파트 이름 Violin").fill("Violin I");
      await p.getByLabel("약칭 Violin").fill("Vln. I");
      await p.getByLabel("약칭 Violin").press("Enter");
      await rendered(p);
      mm = await model(p);
      const vln = mm.project.parts.find((x) => x.instrument.id === "violin");
      // 순서: 피아노 아래로 → Undo
      await p.getByRole("button", { name: "Piano 아래로" }).click();
      await rendered(p);
      mm = await model(p);
      const order2 = names(mm.project);
      await key(p, "Control+z");
      await rendered(p);
      mm = await model(p);
      const order3 = names(mm.project);
      // 클라리넷 첫 마디에 음 입력(기보음 보기) → 실음 보기로 바꾸면 화면 높이만 바뀐다
      await clickMeasureRest(p, 0, 0);
      await setInput(p, true);
      await key(p, "d");
      await setInput(p, false);
      await rendered(p);
      mm = await model(p);
      const cl = mm.project.parts[0];
      const n1 = cl.staves[0].voices[0].events.find((e) => e.kind === "chord").notes[0];
      const pos0 = await S(p, (i) => window.__layout.staffPositionOf(i), n1.id);
      await p.getByRole("button", { name: "기보음 보기" }).click();
      await rendered(p);
      const pos1 = await S(p, (i) => window.__layout.staffPositionOf(i), n1.id);
      mm = await model(p);
      const stored = mm.project.parts[0].staves[0].voices[0].events.find((e) => e.kind === "chord").notes[0].pitch;
      // 실음 보기에서 E 입력 → 실음 E, 저장은 기보음 F♯
      await setInput(p, true);
      await key(p, "e");
      await setInput(p, false);
      await rendered(p);
      mm = await model(p);
      const chords = mm.project.parts[0].staves[0].voices[0].events.filter((e) => e.kind === "chord").sort((a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d);
      const second = chords[1] && chords[1].notes[0].pitch;
      const shownE = chords[1] ? await S(p, (i) => window.__layout.staffPositionOf(i), chords[1].notes[0].id) : null;
      await p.getByRole("button", { name: "실음 보기" }).click();
      await rendered(p);
      // 줄바꿈: 3마디에서 새 줄
      await p.getByRole("button", { name: "마디·조표·박자" }).click();
      await clickMeasureRest(p, 0, 2);
      const yBefore = await S(p, () => [window.__layout.staffBox(1, 0).top, window.__layout.staffBox(2, 0).top]);
      await p.getByLabel("이 마디에서 줄바꿈").check();
      await rendered(p);
      const yAfter = await S(p, () => [window.__layout.staffBox(1, 0).top, window.__layout.staffBox(2, 0).top]);
      mm = await model(p);
      const brk = !!mm.project.measures[2].systemBreak;
      const errs = await S(p, () => window.__composer.state.issues.filter((x) => x.severity === "error").length);
      await shot(p, "17-ensemble.png");
      record(17, "(M3-c) 편성·파트 순서·이름·실음 보기·줄바꿈", [
        check("악기를 고른 순서와 무관하게 총보 순서로 들어간다 (합창 SATB 4파트 포함)", order1 === "Clarinet in B♭,Piano,Soprano,Alto,Tenor,Bass,Violin", order1),
        check("파트 이름·약칭 바꾸기", vln && vln.name === "Violin I" && vln.abbreviation === "Vln. I", vln && `${vln.name}/${vln.abbreviation}`),
        check("Piano 아래로 → 순서 바뀜, Undo로 복구", order2 === "Clarinet in B♭,Soprano,Piano,Alto,Tenor,Bass,Violin I" && order3 === "Clarinet in B♭,Piano,Soprano,Alto,Tenor,Bass,Violin I", `${order2} | ${order3}`),
        check("실음 보기: 클라리넷 음이 한 칸 낮게 그려지고 저장 음은 그대로", Math.round(pos1) === Math.round(pos0) - 1 && stored.step === n1.pitch.step && stored.octave === n1.pitch.octave, `${pos0} → ${pos1}, ${JSON.stringify(stored)}`),
        check("실음 보기에서 E 입력 → 저장은 기보음 F♯, 화면은 E 자리", second && second.step === "F" && second.alter === 1 && shownE !== null, `${JSON.stringify(second)} pos ${shownE}`),
        check("3마디 줄바꿈 → 3마디가 아래 줄로", brk && Math.abs(yBefore[0] - yBefore[1]) < 1 && yAfter[1] > yAfter[0] + 20, `${JSON.stringify(yBefore)} → ${JSON.stringify(yAfter)}`),
        check("검증 오류 0건", errs === 0, errs),
      ]);
      await p.close();
    }

    // ── 18. (M3) 시험 악보 전체(docs/test-scores): 앱으로 가져와 그린 뒤 겹침 0건·음표 연결 (데스크톱 1280, 좁은 화면 390) ──
    {
      const fixtures = fs.readdirSync(path.join(root, "docs/test-scores")).filter((f) => f.endsWith(".cai.json")).sort();
      const checks = [];
      for (const vw of [1280, 390]) {
        const p = await ctx.newPage();
        p.on("pageerror", (e) => errors.push(e.message));
        await p.setViewportSize({ width: vw, height: 900 });
        const rows = [];
        for (const f of fixtures) {
          await p.goto(URL);
          await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", f));
          await p.waitForFunction(() => window.__composer && window.__layout && window.__layoutRevision === window.__composer.state.editor.project.revision, null, { timeout: 30000 });
          await p.addScriptTag({ path: path.join(__dirname, "collide.js") });
          const r = await S(p, () => {
            const proj = window.__composer.state.editor.project;
            let expected = 0;
            for (const part of proj.parts) for (const st of part.staves) for (const v of st.voices) for (const e of v.events) if (e.kind === "chord") expected += e.notes.length;
            const mapped = new Set(window.__layout.mappedIds());
            let mappedNotes = 0;
            for (const part of proj.parts) for (const st of part.staves) for (const v of st.voices) for (const e of v.events) if (e.kind === "chord") for (const n of e.notes) if (mapped.has(n.id)) mappedNotes++;
            const c = window.__findCollisions(document.querySelector('[data-testid="score"]'));
            const sheet = document.querySelector('[data-testid="score"]');
            return { expected, mappedNotes, counts: c.counts, overlaps: c.overlaps.length, first: c.overlaps[0], widened: sheet.style.width || "" };
          });
          rows.push({ f, ...r });
          if (f.startsWith("dense")) await shot(p, `18-dense-${vw}px.png`);
          if (f.startsWith("percussion") && vw === 1280) await shot(p, `18-percussion-1280px.png`);
        }
        await p.close();
        const bad = rows.filter((x) => x.overlaps > 0);
        const unmapped = rows.filter((x) => x.mappedNotes !== x.expected);
        checks.push(check(`폭 ${vw}: ${fixtures.length}종 모두 음표머리·임시표·셈여림·글자 겹침 0건`, bad.length === 0, bad.map((x) => `${x.f} ${x.overlaps}건 ${JSON.stringify(x.first)}`).join(" | ") || rows.map((x) => `${x.f.replace(".cai.json", "")}:${JSON.stringify(x.counts)}${x.widened ? ` 넓힘 ${x.widened}` : ""}`).join(" ")));
        checks.push(check(`폭 ${vw}: ${fixtures.length}종 모든 음표가 화면 음표머리에 연결`, unmapped.length === 0, unmapped.map((x) => `${x.f} ${x.mappedNotes}/${x.expected}`).join(" | ")));
      }
      record(18, `(M3) 시험 악보 ${fixtures.length}종 겹침 검사·화면 연결`, checks);
    }

    // ── 19. (M3) 음높이 없는 타악기 오선 입력·조표 없음, 음표 간격 설정 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "percussion.cai.json"));
      await rendered(p);
      let mm = await model(p);
      const unp = mm.project.parts.map((x) => !!x.instrument.unpitched);
      const sig = await S(p, () => window.__layout.signatures(0).map((x) => x.key));
      const lineCounts = await S(p, () => [0, 1, 2, 3, 4, 5].map((si) => window.__layout.staffBox(0, si)?.lines ?? null));
      // 트라이앵글(5번째 오선) 첫 마디 온쉼표 선택 → 입력 모드에서 D 입력 → 저장은 표시 위치 E4, 화면은 한 줄 오선의 줄(위치 0)
      await setInput(p, false);
      {
        const rid = mm.project.parts[4].staves[0].voices[0].events.find((e) => e.kind === "rest" && e.position.measureId === mm.project.measures[0].id).id;
        const c = await centerOf(p, rid);
        await p.mouse.click(c.x, c.y);
      }
      await setInput(p, true);
      await key(p, "d");
      await setInput(p, false);
      await rendered(p);
      mm = await model(p);
      const tri = mm.project.parts[4].staves[0].voices[0].events.filter((e) => e.kind === "chord" && e.position.measureId === mm.project.measures[0].id);
      const triPitch = tri[0]?.notes[0]?.pitch;
      const triPos = tri[0] ? await S(p, (i) => window.__layout.staffPositionOf(i), tri[0].notes[0].id) : null;
      // 반음 올리기(↑)는 타악기 음을 바꾸지 않는다
      await key(p, "ArrowUp");
      await rendered(p);
      mm = await model(p);
      const triAfter = mm.project.parts[4].staves[0].voices[0].events.find((e) => e.id === tri[0]?.id)?.notes[0]?.pitch;
      // 음표 간격: 스네어 1마디 첫 음~마지막 음 가로 거리
      const span = () =>
        S(p, () => {
          const pr = window.__composer.state.editor.project;
          const ev = pr.parts[1].staves[0].voices[0].events.filter((e) => e.kind === "chord" && e.position.measureId === pr.measures[0].id);
          ev.sort((a, b) => a.position.offset.n / a.position.offset.d - b.position.offset.n / b.position.offset.d);
          const x = (e) => window.__layout.noteHead(e.notes[0].id).getBoundingClientRect().x;
          return x(ev.at(-1)) - x(ev[0]);
        });
      const w1 = await span();
      await p.getByRole("button", { name: "마디·조표·박자" }).click();
      await p.getByLabel("음표 간격").selectOption("1.6");
      await rendered(p);
      const w16 = await span();
      mm = await model(p);
      const stored = mm.project.layout?.noteSpacing;
      await key(p, "Control+z");
      await rendered(p);
      const wUndo = await span();
      mm = await model(p);
      await shot(p, "19-percussion-spacing.png");
      await p.close();
      record(19, "(M3) 타악기 오선 입력·조표 없음, 음표 간격 설정", [
        check("스네어·베이스 드럼·심벌·트라이앵글은 unpitched, 팀파니·바이올린은 음높이 있음", JSON.stringify(unp) === JSON.stringify([false, true, true, true, true, false]), JSON.stringify(unp)),
        check("타악기 4파트는 한 줄 오선, 팀파니·바이올린은 5줄", JSON.stringify(lineCounts) === JSON.stringify([5, 1, 1, 1, 1, 5]), JSON.stringify(lineCounts)),
        check("D장조에서 팀파니·바이올린에만 조표, 타악기 오선 4개에는 조표 없음", JSON.stringify(sig) === JSON.stringify([true, false, false, false, false, true]), JSON.stringify(sig)),
        check("트라이앵글에 D를 입력해도 표시 위치 E4(변화량 0)로 저장", triPitch && triPitch.step === "E" && triPitch.octave === 4 && triPitch.alter === 0, JSON.stringify(triPitch)),
        check("화면에서 한 줄 오선의 줄 위(오선 위치 0)에 그려짐", triPos !== null && Math.round(triPos) === 0, triPos),
        check("반음 올리기 뒤에도 E4 그대로", JSON.stringify(triAfter) === JSON.stringify(triPitch), JSON.stringify(triAfter)),
        check(`음표 간격 '아주 넓게'(1.6)로 저장하고 첫 음~끝 음 거리 증가 ${w1.toFixed(0)}→${w16.toFixed(0)}px`, stored === 1.6 && w16 > w1 * 1.2, `${w1}→${w16}`),
        check("Undo로 간격 설정 해제·거리 복원", mm.project.layout?.noteSpacing === undefined && Math.abs(wUndo - w1) < 1, `${wUndo} vs ${w1}`),
      ]);
    }

    // ── 20. (M4) MusicXML·MXL 가져오기: 우리 MXL 왕복, 다른 프로그램 형태 파일의 손실 보고서 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      // (a) 시험 악보 chamber를 열어 MXL로 내보내고, 홈에서 그 파일을 다시 가져온다.
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "chamber.cai.json"));
      await rendered(p);
      const orig = await model(p);
      const count = (proj) => proj.parts.flatMap((x) => x.staves.flatMap((s) => s.voices.flatMap((v) => v.events))).filter((e) => e.kind === "chord").reduce((a, e) => a + e.notes.length, 0);
      await p.getByRole("button", { name: "파일" }).click();
      const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "MusicXML 압축(.mxl)" }).click()]);
      const mxlPath = path.join(outDir, "exports", "e2e-chamber.mxl");
      await d.saveAs(mxlPath);
      const head = fs.readFileSync(mxlPath).subarray(0, 4).toString("latin1");
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(mxlPath);
      await rendered(p);
      const back = await model(p);
      const reportShownA = await p.getByTestId("import-report").count();
      // (b) 다른 프로그램 형태 파일: 보고서가 먼저 나온다.
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(__dirname, "fixtures", "foreign.musicxml"));
      await p.getByTestId("import-report").waitFor();
      const reportText = await p.getByTestId("import-report").innerText();
      await shot(p, "20-import-report.png");
      await p.getByRole("button", { name: "작품으로 저장하고 열기" }).click();
      await rendered(p);
      const fm = await model(p);
      const fpart = fm.project.parts[0];
      const fev = fpart.staves[0].voices[0].events;
      const mapped = await S(p, () => window.__layout.mappedIds().length);
      await shot(p, "20-foreign-opened.png");
      await p.close();
      record(20, "(M4) MusicXML·MXL 가져오기와 손실 보고서", [
        check("MXL 내보내기 파일이 zip(PK)으로 시작", head === "PK\u0003\u0004", JSON.stringify(head)),
        check(`MXL 다시 가져오기: 손실 없어 보고서 없이 바로 열림, 음 ${count(orig.project)} = ${count(back.project)}, 파트 ${back.project.parts.length}`, reportShownA === 0 && count(orig.project) === count(back.project) && back.project.parts.length === orig.project.parts.length),
        check("다른 형태 파일: 보고서에 가사·화음 기호·꾸밈음 손실과 템포 메모 표시", ["note/lyric", "measure/harmony", "note/grace", "4분음표 = 120"].every((x) => reportText.includes(x)), reportText.replace(/\s+/g, " ").slice(0, 300)),
        check("'Piano (right)'을 피아노로 인식, 제목은 movement-title", fpart.instrument.id === "piano" && fm.project.title === "Foreign Test", `${fpart.instrument.id} ${fm.project.title}`),
        check("2/4의 온쉼표 마디는 빈 마디, F장조, 3마디 화음 F4+A4", !fev.some((e) => e.position.measureId === fm.project.measures[1].id) && fm.project.timeline.keySignatures[0].fifths === -1 && fev.some((e) => e.kind === "chord" && e.notes.length === 2), JSON.stringify(fev.map((e) => e.kind))),
        check(`화면 연결: 음 5개·쉼표 포함 ${mapped}개 요소`, mapped >= 5, mapped),
      ]);
    }

    // ── 21. (M4) MIDI 가져오기: 시험 악보 chamber를 MIDI로 내보내 다시 가져온다 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "chamber.cai.json"));
      await rendered(p);
      const orig = await model(p);
      await p.getByRole("button", { name: "파일" }).click();
      const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "MIDI", exact: true }).click()]);
      const midPath = path.join(outDir, "exports", "e2e-chamber.mid");
      await d.saveAs(midPath);
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(midPath);
      await p.getByTestId("import-report").waitFor();
      const reportText = await p.getByTestId("import-report").innerText();
      await p.getByRole("button", { name: "작품으로 저장하고 열기" }).click();
      await rendered(p);
      const back = await model(p);
      // 기보 음높이 집합 비교 (붙임줄로 나뉜 조각 수는 달라도 된다)
      const pitches = (proj) => [...new Set(proj.parts.flatMap((x, pi) => x.staves.flatMap((s) => s.voices.flatMap((v) => v.events.filter((e) => e.kind === "chord").flatMap((e) => e.notes.map((n) => `${pi}:${n.pitch.step}${n.pitch.alter}${n.pitch.octave}`))))))].sort();
      const pa = pitches(orig.project);
      const pb = pitches(back.project);
      const mapped = await S(p, () => window.__layout.mappedIds().length);
      const msg = back.message?.text ?? "";
      await shot(p, "21-midi-imported.png");
      await p.close();
      record(21, "(M4) MIDI 가져오기", [
        check("가져오기 보고서에 박 정렬·성부 메모", reportText.includes("성부는 나누지 않았습니다"), reportText.replace(/\s+/g, " ").slice(0, 200)),
        check(`파트·악기 그대로 (${back.project.parts.map((x) => x.instrument.id).join(",")})`, JSON.stringify(back.project.parts.map((x) => x.instrument.id)) === JSON.stringify(orig.project.parts.map((x) => x.instrument.id))),
        check(`파트별 기보 음높이 집합 같음 (${pb.length}종)`, JSON.stringify(pa) === JSON.stringify(pb), pa.filter((x) => !pb.includes(x)).concat(pb.filter((x) => !pa.includes(x))).join(" ")),
        check(`화면 연결 ${mapped}개, 오류 메시지 없음`, mapped > 0 && back.message?.kind !== "error", msg),
      ]);
    }

    // ── 22. (M4) PDF·PNG 내보내기: 인쇄용 페이지(A4·Letter), 한글 제목, 페이지 고르기 ──
    {
      const { unzipSync } = require(require.resolve("fflate", { paths: [path.join(root, "packages/io")] }));
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "ensemble.cai.json"));
      await rendered(p);
      await p.getByLabel("작품 제목").fill("봄의 노래 합주");
      await p.getByLabel("작품 제목").press("Enter");
      await rendered(p);
      await p.getByRole("button", { name: "파일" }).click();
      const save = async (button, name) => {
        const [d] = await Promise.all([p.waitForEvent("download", { timeout: 60000 }), p.getByRole("button", { name: button, exact: true }).click()]);
        const f = path.join(outDir, "exports", name);
        await d.saveAs(f);
        await p.getByRole("button", { name: button, exact: true }).waitFor({ state: "visible" });
        await p.waitForFunction(() => !document.querySelector(".panel button[disabled]"));
        return fs.readFileSync(f);
      };
      const pdfInfo = (buf) => {
        const t = buf.toString("latin1");
        return {
          head: t.slice(0, 5),
          pages: (t.match(/\/Type \/Page\b(?!s)/g) ?? []).length,
          media: /\/MediaBox \[([^\]]+)\]/.exec(t)?.[1].trim().split(/\s+/).map(Number) ?? [],
          kr: t.includes("ComposerSansKR"),
          fontFile: t.includes("/FontFile2"),
        };
      };
      const pngSize = (buf) => ({ sig: buf.subarray(1, 4).toString("latin1"), w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) });
      const t0 = Date.now();
      const a4 = pdfInfo(await save("PDF", "e2e-print-a4.pdf"));
      const pdfMs = Date.now() - t0;
      const zip = unzipSync(new Uint8Array(await save("PNG", "e2e-print-pages.zip")));
      const zipNames = Object.keys(zip).sort();
      const zipSizes = zipNames.map((n) => pngSize(Buffer.from(zip[n])));
      await p.getByLabel("페이지").fill("2");
      const one = pdfInfo(await save("PDF", "e2e-print-page2.pdf"));
      const png2 = pngSize(await save("PNG", "e2e-print-page2.png"));
      await p.getByLabel("페이지").fill("9");
      await p.getByRole("button", { name: "PDF", exact: true }).click();
      await p.waitForFunction(() => document.querySelector("[data-testid=message]")?.textContent?.includes("페이지는"));
      const badRange = await p.getByTestId("message").innerText();
      await p.getByLabel("페이지").fill("");
      await p.getByLabel("용지").selectOption("Letter");
      const letter = pdfInfo(await save("PDF", "e2e-print-letter.pdf"));
      const leftovers = await S(p, () => document.querySelectorAll("body > div[aria-hidden=true]").length);
      await p.close();
      const near = (a, b) => Math.abs(a - b) < 0.5;
      record(22, "(M4) PDF·PNG 내보내기", [
        check(`A4 PDF: ${a4.pages}쪽, 용지 ${a4.media.slice(2).map(Math.round).join("×")}pt, ${pdfMs}ms`, a4.head === "%PDF-" && a4.pages === 2 && near(a4.media[2], 595.28) && near(a4.media[3], 841.89)),
        check("한글 글꼴을 넣음(제목 '봄의 노래 합주')", a4.kr && a4.fontFile),
        check(`여러 쪽 PNG는 zip (${zipNames.join(", ")})`, zipNames.length === 2 && zipSizes.every((z) => z.sig === "PNG" && z.w === 1654 && z.h === 2339), JSON.stringify(zipSizes)),
        check(`페이지 "2": PDF ${one.pages}쪽, PNG ${png2.w}×${png2.h}`, one.pages === 1 && png2.sig === "PNG" && png2.w === 1654),
        check("없는 페이지는 안내 메시지", badRange.includes("1~2")),
        check(`Letter PDF: 용지 ${letter.media.slice(2).map(Math.round).join("×")}pt`, letter.pages >= 1 && near(letter.media[2], 612) && near(letter.media[3], 792)),
        check(`임시 그리기 상자 정리 (${leftovers}개 남음)`, leftovers === 0),
      ]);
    }

    // ── 23. (M4) 작품 관리: 폴더·태그·검색·휴지통·버전 기록·전체 백업과 복원 ──
    {
      const { unzipSync, strFromU8 } = require(require.resolve("fflate", { paths: [path.join(root, "packages/io")] }));
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true }); // 빈 저장소
      const p = await c.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      const answers = [];
      const dialogs = [];
      p.on("dialog", (d) => {
        dialogs.push(d.message());
        void d.accept(d.type() === "prompt" ? (answers.shift() ?? "") : undefined);
      });
      const titles = async () => (await p.locator("[data-testid=project-list] li").evaluateAll((ls) => ls.map((l) => l.dataset.title))).sort();
      const row = (title) => p.locator(`[data-testid=project-list] li[data-title="${title}"]`);
      const home = async () => {
        await p.goto(URL);
        await p.getByLabel("보기").waitFor();
      };
      // 작품 두 개 가져오기
      for (const f of ["piano8", "chamber"]) {
        await p.goto(URL);
        await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", `${f}.cai.json`));
        await rendered(p);
      }
      await home();
      const all = await titles();
      const [piano, chamber] = [all.find((t) => t.includes("Piano")), all.find((t) => t.includes("Chamber"))];
      // 폴더·태그
      answers.push("학교 숙제");
      await row(piano).getByRole("button", { name: "폴더" }).click();
      await p.waitForTimeout(200);
      answers.push("#피아노, 연습 , 피아노");
      await row(piano).getByRole("button", { name: "태그" }).click();
      await p.waitForTimeout(200);
      const rowText = await row(piano).innerText();
      await p.getByLabel("보기").selectOption("f:학교 숙제");
      const inFolder = await titles();
      await p.getByLabel("보기").selectOption("all");
      await p.locator(".tag-bar").getByRole("button", { name: /#피아노/ }).click();
      const byTag = await titles();
      await p.getByLabel("작품 검색").fill("숙제");
      const bySearch = await titles();
      await p.getByLabel("작품 검색").fill("");
      // 휴지통: 삭제 → 목록에서 빠짐 → 휴지통에 있음 → 되살리기
      await row(chamber).getByRole("button", { name: "삭제" }).click();
      await p.getByTestId("home-notice").waitFor();
      const afterTrash = await titles();
      await p.getByLabel("보기").selectOption("trash");
      const inTrash = await titles();
      await row(chamber).getByRole("button", { name: "되살리기" }).click();
      await p.getByText("휴지통이 비어 있습니다.").waitFor();
      await p.getByLabel("보기").selectOption("all");
      const restoredFromTrash = (await titles()).length;

      // 버전 기록: 열 때 자동 기록 → 저장 지점 → 제목 바꾸기 → 저장 지점으로 되돌리기
      await row(piano).locator("button.open").click();
      await rendered(p);
      await p.getByRole("button", { name: "버전", exact: true }).click();
      await p.getByTestId("versions").locator("li").first().waitFor();
      const autoOnOpen = await p.getByTestId("versions").locator("li[data-kind=auto]").count();
      await p.getByLabel("버전 이름").fill("첫 버전");
      await p.getByRole("button", { name: "지금 버전 저장" }).click();
      await p.getByTestId("versions").locator("li[data-kind=manual]").waitFor();
      await p.getByLabel("작품 제목").fill("바뀐 제목");
      await p.getByLabel("작품 제목").press("Enter");
      await rendered(p);
      await p.getByTestId("versions").locator("li[data-kind=manual]").getByRole("button", { name: "이 버전으로 되돌리기" }).click();
      await p.waitForFunction(() => { const i = document.querySelector('[aria-label="작품 제목"]'); return !!i && i.value !== "바뀐 제목"; }, null, { timeout: 20000 });
      await rendered(p);
      const titleAfter = await p.getByLabel("작품 제목").inputValue();
      const undoDisabled = await p.getByTitle("되돌리기 (Ctrl+Z)").isDisabled();
      await p.getByRole("button", { name: "버전", exact: true }).click();
      await p.getByTestId("versions").locator("li[data-kind=before-restore]").waitFor();
      const kinds = await p.getByTestId("versions").locator("li").evaluateAll((ls) => ls.map((l) => l.dataset.kind));
      await shot(p, "23-versions.png");

      // 전체 백업
      await home();
      const [d] = await Promise.all([p.waitForEvent("download"), p.getByRole("button", { name: "전체 백업" }).click()]);
      const zipPath = path.join(outDir, "exports", "e2e-backup.zip");
      await d.saveAs(zipPath);
      const z = unzipSync(new Uint8Array(fs.readFileSync(zipPath)));
      const manifest = JSON.parse(strFromU8(z["manifest.json"]));
      const pm = manifest.projects.find((x) => x.title === piano);
      await c.close();

      // 다른 브라우저(빈 저장소)에 복원 → 두 번째 복원은 모두 건너뜀
      const c2 = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const p2 = await c2.newPage();
      p2.on("pageerror", (e) => errors.push(e.message));
      p2.on("dialog", (dd) => void dd.accept());
      await p2.goto(URL);
      await p2.locator('input[type="file"]').setInputFiles(zipPath);
      await p2.getByTestId("home-notice").waitFor();
      const first = await p2.getByTestId("home-notice").innerText();
      const restoredTitles = (await p2.locator("[data-testid=project-list] li").evaluateAll((ls) => ls.map((l) => l.dataset.title))).sort();
      const folderShown = await p2.locator(`[data-testid=project-list] li[data-title="${piano}"]`).innerText();
      await p2.locator('input[type="file"]').setInputFiles(zipPath);
      await p2.waitForFunction(() => document.querySelector("[data-testid=home-notice]")?.textContent?.includes("건너뜀 2개"), null, { timeout: 10000 }).catch(() => undefined);
      const second = await p2.getByTestId("home-notice").innerText();
      await p2.locator(`[data-testid=project-list] li[data-title="${piano}"] button.open`).click();
      await rendered(p2);
      await p2.getByRole("button", { name: "버전", exact: true }).click();
      await p2.getByTestId("versions").locator("li").first().waitFor();
      const versionsAfterRestore = await p2.getByTestId("versions").locator("li").count();
      await c2.close();

      record(23, "(M4) 작품 관리: 폴더·태그·휴지통·버전·전체 백업", [
        check(`폴더·태그 표시 (${rowText.replace(/\s+/g, " ").slice(0, 60)})`, rowText.includes("학교 숙제") && rowText.includes("#피아노 #연습") && !rowText.includes("#피아노 #연습 #피아노")),
        check(`폴더 보기 ${inFolder.length}개, 태그 ${byTag.length}개, 검색 '숙제' ${bySearch.length}개`, [inFolder, byTag, bySearch].every((x) => x.length === 1 && x[0] === piano)),
        check("삭제하면 휴지통으로, 되살리기", !afterTrash.includes(chamber) && inTrash.length === 1 && inTrash[0] === chamber && restoredFromTrash === 2),
        check(`버전: 열 때 자동 ${autoOnOpen}개, 되돌린 제목 '${titleAfter}', 실행 취소 비움 ${undoDisabled}`, autoOnOpen === 1 && titleAfter === piano && undoDisabled),
        check(`버전 종류 [${kinds.join(", ")}]`, kinds.slice(0, 2).includes("before-restore") && kinds.includes("manual") && kinds.includes("auto")),
        check(`전체 백업: 작품 ${manifest.projects.length}개, 버전 ${manifest.versions.length}개, 폴더·태그 보존`, manifest.projects.length === 2 && manifest.versions.length >= 3 && pm?.folder === "학교 숙제" && JSON.stringify(pm?.tags) === JSON.stringify(["피아노", "연습"]) && !!z[pm.file]),
        check(`빈 브라우저에 복원 (${first})`, first.includes("새로 추가 2개") && JSON.stringify(restoredTitles) === JSON.stringify([...all]) && folderShown.includes("학교 숙제")),
        check(`같은 백업 다시 복원은 덮어쓰지 않음 (${second})`, second.includes("건너뜀 2개") && second.includes("새로 추가 0개")),
        check(`복원한 작품의 버전 기록 ${versionsAfterRestore}개`, versionsAfterRestore === manifest.versions.filter((v) => v.projectId === pm.id).length),
      ]);
    }

    // ── 24. (M4) 템플릿과 예제 작품 ──
    {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
      const p = await c.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      const made = [];
      // 이전 작품의 화면 정보가 남아 있으므로, 주소의 작품 ID가 그려질 때까지 기다린다.
      const opened = () =>
        p.waitForFunction(() => {
          const id = /^#\/edit\/(.+)$/.exec(location.hash)?.[1];
          return !!id && window.__composer?.state.editor.project.id === id && window.__layout && window.__layoutRevision === window.__composer.state.editor.project.revision;
        }, null, { timeout: 30000 });
      for (const id of ["string-quartet", "orchestra-sketch"]) {
        await p.goto(URL + "#/new");
        await p.getByLabel("템플릿").selectOption(id);
        const info = await p.getByTestId("template-info").innerText();
        const checkboxes = await p.locator('.new-project input[type="checkbox"]').count();
        await p.getByRole("button", { name: "만들기" }).click();
        await opened();
        const m = await model(p);
        const events = m.project.parts.flatMap((x) => x.staves.flatMap((s) => s.voices.flatMap((v) => v.events))).length;
        made.push({ info, checkboxes, names: m.project.parts.map((x) => x.name), bars: m.project.measures.length, events });
      }
      const examples = [];
      for (const id of ["twinkle", "ode-to-joy", "frere-jacques"]) {
        await p.goto(URL + "#/new");
        await p.locator(`[data-example="${id}"]`).getByRole("button", { name: "열기" }).click();
        await opened();
        const m = await model(p);
        const notes = m.project.parts.flatMap((x) => x.staves.flatMap((s) => s.voices.flatMap((v) => v.events.filter((e) => e.kind === "chord")))).length;
        const mapped = await S(p, () => window.__layout.mappedIds().length);
        await shot(p, `24-example-${id}.png`);
        examples.push({ id, title: m.project.title, parts: m.project.parts.length, notes, mapped, msg: m.message?.kind });
      }
      await p.goto(URL);
      await p.locator(".tag-bar").getByRole("button", { name: /#예제/ }).click();
      const tagged = await p.locator("[data-testid=project-list] li").count();
      await c.close();
      const [sq, orch] = made;
      record(24, "(M4) 템플릿·예제 작품", [
        check(`현악 4중주 템플릿 (${sq.names.join(", ")}, ${sq.bars}마디, 음 ${sq.events}개)`, JSON.stringify(sq.names) === JSON.stringify(["Violin I", "Violin II", "Viola", "Violoncello"]) && sq.bars === 16 && sq.events === 0),
        check("템플릿 정보 표시, 템플릿을 고르면 악기 체크박스 숨김", sq.info.includes("사용 조건") && sq.checkboxes === 0),
        check(`오케스트라 스케치 (${orch.names.length}파트)`, orch.names.length === 13 && orch.bars === 16),
        check(`예제 3개 열기 (${examples.map((e) => `${e.title}:${e.notes}음`).join(", ")})`, examples.every((e) => e.notes > 20 && e.mapped > 0 && e.msg !== "error")),
        check(`예제에 #예제 태그 (${tagged}개)`, tagged === 3),
      ]);
    }

    // ── 25. (M5) 샘플 음원 ──
    {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const p = await c.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(URL);
      const all = await S(p, async () => {
        const manifest = await fetch("samples/manifest.json").then((r) => r.json());
        const ctx = new OfflineAudioContext(1, 1, 44100);
        const bad = [];
        let n = 0;
        for (const s of Object.values(manifest.sets).flat()) {
          try {
            const b = await ctx.decodeAudioData(await (await fetch("samples/" + s.f)).arrayBuffer());
            if (!b.getChannelData(0).some((x) => Math.abs(x) > 0.005)) bad.push(s.f + " 무음");
          } catch (e) { bad.push(s.f + " " + e.message); }
          n++;
        }
        return { n, sets: Object.keys(manifest.sets).length, bad };
      });
      await p.goto(URL + "#/licenses");
      const credit = await p.locator(".licenses").innerText();
      // 음원을 불러올 수 없을 때: 안내를 띄우고 합성음으로 재생한다
      await c.route("**/samples/**", (r) => r.abort());
      await p.goto(URL + "#/new");
      await p.locator('[data-example="twinkle"]').getByRole("button", { name: "열기" }).click();
      await p.waitForFunction(() => window.__composer && location.hash.startsWith("#/edit/") && window.__layout);
      await S(p, () => {
        window.__n = 0;
        const orig = AudioContext.prototype.createOscillator;
        AudioContext.prototype.createOscillator = function () { window.__n++; return orig.call(this); };
        window.__composer.set({ selection: [], measureId: window.__composer.project.measures[0].id });
      });
      await key(p, " ");
      await p.waitForFunction(() => window.__n > 0, null, { timeout: 30000 }).catch(() => {});
      const fallback = await S(p, () => ({ n: window.__n, msg: window.__composer.state.message?.text ?? "" }));
      await key(p, "Escape");
      await c.close();
      record(25, "(M5) 샘플 음원: 복호·출처 표시·실패 대체", [
        check(`음원 ${all.n}개(${all.sets}세트)를 모두 복호`, all.sets === 24 && all.n > 400 && all.bad.length === 0, all.bad.slice(0, 5).join(", ")),
        check("라이선스 화면에 음원 출처 표시", ["VSCO", "Weresax", "FreePats", "Fluid R3"].every((t) => credit.includes(t))),
        check("불러오기 실패 시 합성음 재생과 안내", fallback.n > 0 && fallback.msg.includes("합성음"), JSON.stringify(fallback)),
      ]);
    }

    // ── 26. (M5) 셈여림·헤어핀 재생 ──
    {
      const c = await browser.newContext({ viewport: { width: 1280, height: 900 } });
      const p = await c.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      const dyn = (v) => `<direction placement="below"><direction-type><dynamics><${v}/></dynamics></direction-type></direction>`;
      const wedge = (t) => `<direction placement="below"><direction-type><wedge type="${t}"/></direction-type></direction>`;
      const whole = `<note><pitch><step>A</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>`;
      const xml = `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Violin</part-name></score-part></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes>${dyn("p")}${wedge("crescendo")}${whole}${wedge("stop")}</measure><measure number="2">${dyn("f")}${whole}</measure></part></score-partwise>`;
      const file = path.join(outDir, "exports", "e2e-hairpin.musicxml");
      fs.writeFileSync(file, xml);
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(file);
      // 직접 쓴 파일이라 가져오기 보고서가 뜰 수 있다
      const open = p.getByRole("button", { name: "작품으로 저장하고 열기" });
      await Promise.race([open.waitFor().then(() => open.click()), p.waitForURL(/#\/edit\//)]).catch(() => {});
      await p.waitForFunction(() => window.__composer && location.hash.startsWith("#/edit/") && window.__layout, null, { timeout: 30000 });
      await S(p, () => {
        window.__gain = [];
        for (const name of ["setValueAtTime", "linearRampToValueAtTime"]) {
          const orig = AudioParam.prototype[name];
          AudioParam.prototype[name] = function (v, t) { window.__gain.push({ name, v, t }); return orig.call(this, v, t); };
        }
        window.__composer.set({ selection: [], measureId: window.__composer.project.measures[0].id });
      });
      await key(p, " ");
      await p.waitForFunction(() => window.__gain.length >= 3, null, { timeout: 30000 });
      const gain = await S(p, () => window.__gain);
      const violin = await S(p, () => window.__composer.project.parts[0].instrument.id);
      await key(p, "Escape");
      await c.close();
      const ramps = gain.filter((g) => g.name === "linearRampToValueAtTime");
      const sets = gain.filter((g) => g.name === "setValueAtTime");
      const end = ramps.at(-1);
      record(26, "(M5) 셈여림·헤어핀 재생", [
        check("가져온 악기 = 바이올린", violin === "violin", violin),
        check("크레셴도: 온음표가 울리는 동안 음량이 커짐", ramps.length > 0 && end.v > sets[0].v * 2, JSON.stringify(gain.slice(0, 6))),
        check("크레셴도 끝 음량 = 다음 f 음의 음량", sets.some((g) => Math.abs(g.t - end.t) < 0.01 && g !== sets[0] && Math.abs(g.v / end.v - 1) < 0.35), JSON.stringify(gain.slice(0, 6))),
      ]);
    }

    // ── 27. (M5) 재생 제어: 일시정지·계속·구간 반복·메트로놈·카운트인 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.addInitScript(() => {
        window.__clicks = 0;
        const start = OscillatorNode.prototype.start;
        OscillatorNode.prototype.start = function (t) {
          if (this.frequency.value === 1760 || this.frequency.value === 1175) window.__clicks++;
          return start.call(this, t);
        };
      });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "piano8.cai.json"));
      await rendered(p);
      const st = () => S(p, () => { const x = window.__composer.state; return { playing: x.playing, paused: x.paused, position: x.position, length: x.length, bar: x.bar, loop: x.loop }; });
      const group = p.getByRole("group", { name: "재생 제어" });
      await group.getByRole("button", { name: "▶ 선택부터" }).click();
      await p.waitForFunction(() => window.__composer.state.position > 1, null, { timeout: 30000 });
      await p.keyboard.press("Space");
      const paused = await st();
      await p.waitForTimeout(500);
      const still = await st();
      await group.getByRole("button", { name: "▶ 계속" }).click();
      await p.waitForFunction((x) => window.__composer.state.position > x + 0.5, paused.position, { timeout: 30000 });
      const resumed = await st();
      await group.getByRole("slider", { name: "재생 위치" }).fill("10");
      await p.waitForFunction(() => window.__composer.state.position >= 10, null, { timeout: 30000 });
      const sought = await st();
      await group.getByRole("button", { name: "■" }).click();
      const stopped = await st();
      // 2마디만 반복 (♩=96: 2.5초). 카운트인과 메트로놈 켜기
      await group.getByRole("button", { name: "🔁 구간 반복" }).click();
      await group.getByRole("combobox", { name: "반복 끝 마디" }).selectOption({ label: "2" });
      await group.getByRole("combobox", { name: "반복 시작 마디" }).selectOption({ label: "2" });
      await group.getByRole("button", { name: "메트로놈" }).click();
      await group.getByRole("button", { name: "카운트인" }).click();
      await S(p, () => { window.__clicks = 0; });
      await group.getByRole("button", { name: "▶ 선택부터" }).click();
      await p.waitForFunction(() => window.__composer.state.playing);
      await p.waitForTimeout(8000); // 카운트인 2.5초 + 2.5초짜리 구간 두 번 이상
      const looping = await st();
      const clicks = await S(p, () => window.__clicks);
      await shot(p, "27-transport.png");
      await p.keyboard.press("Escape");
      const ended = await st();
      await p.close();
      record(27, "(M5) 재생 제어", [
        check("Space로 일시정지하면 위치가 멈춘다", !paused.playing && paused.paused && paused.position > 0.9 && still.position === paused.position, JSON.stringify([paused, still])),
        check("계속을 누르면 그 위치부터 이어진다", resumed.playing && resumed.position > paused.position && resumed.position < paused.position + 3, JSON.stringify(resumed)),
        check("위치 막대로 10초(5마디)로 이동", sought.position >= 10 && sought.position < 12 && sought.bar === 4, JSON.stringify(sought)),
        check("정지하면 처음 상태", !stopped.playing && !stopped.paused && stopped.position === 0),
        check("2마디 구간 반복: 2.5초 길이로 계속 돌아간다", looping.playing && looping.length === 2.5 && looping.bar === 1 && looping.position < 2.5, JSON.stringify(looping)),
        check("카운트인 4번 + 반복마다 4박 예약", clicks >= 12 && clicks % 4 === 0, String(clicks)),
        check("Esc로 정지", !ended.playing && !ended.paused),
      ]);
    }

    // ── 28. (M5) 파트 믹서: 음소거·솔로·음량 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      // 스피커로 가는 신호의 크기를 재는 분석기를 끼운다
      await p.addInitScript(() => {
        const connect = AudioNode.prototype.connect;
        AudioNode.prototype.connect = function (dest, ...rest) {
          if (dest instanceof AudioDestinationNode) {
            if (!window.__analyser) window.__analyser = this.context.createAnalyser();
            connect.call(this, window.__analyser);
          }
          return connect.call(this, dest, ...rest);
        };
      });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "chamber.cai.json"));
      await rendered(p);
      /** 0.6초 동안의 최대 진폭. */
      const level = () => S(p, async () => {
        const a = window.__analyser, data = new Float32Array(a.fftSize);
        let peak = 0;
        for (let i = 0; i < 20; i++) {
          a.getFloatTimeDomainData(data);
          for (const x of data) peak = Math.max(peak, Math.abs(x));
          await new Promise((r) => setTimeout(r, 30));
        }
        return peak;
      });
      const transport = p.getByRole("group", { name: "재생 제어" });
      await transport.getByRole("button", { name: /^믹서/ }).click();
      const mixer = p.getByRole("group", { name: "파트 믹서" });
      const names = await mixer.locator(".mixer-name").allInnerTexts();
      await transport.getByRole("button", { name: "구간 반복" }).click();
      const count = await transport.getByRole("combobox", { name: "반복 끝 마디" }).locator("option").count();
      await transport.getByRole("combobox", { name: "반복 끝 마디" }).selectOption({ label: String(count) });
      await transport.getByRole("button", { name: "▶ 선택부터" }).click();
      await p.waitForFunction(() => window.__composer.state.position > 0.5, null, { timeout: 30000 });
      const all = await level();
      for (const n of names) await mixer.getByRole("button", { name: `${n} 음소거` }).click();
      await p.waitForTimeout(400);
      const muted = await level();
      for (const n of names) await mixer.getByRole("button", { name: `${n} 음소거` }).click();
      await mixer.getByRole("button", { name: `${names[1]} 솔로` }).click();
      await p.waitForTimeout(400);
      const solo = await level();
      await mixer.getByRole("slider", { name: `${names[1]} 음량` }).fill("0");
      await p.waitForTimeout(400);
      const zero = await level();
      await shot(p, "28-mixer.png");
      await mixer.getByRole("button", { name: "처음 값" }).click();
      await p.waitForTimeout(400);
      const reset = await level();
      await p.close();
      record(28, "(M5) 파트 믹서", [
        check("파트 4개가 믹서에 나온다", names.length === 4, names.join()),
        check("모두 음소거하면 무음, 처음에는 소리 있음", all > 0.02 && muted < 0.002, `${all} ${muted}`),
        check("솔로 파트만 켜면 소리 있음", solo > 0.01, String(solo)),
        check("솔로 파트 음량 0%면 무음", zero < 0.002, String(zero)),
        check("처음 값으로 돌리면 다시 소리", reset > 0.02, String(reset)),
      ]);
    }

    // ── 29. (M5) WAV 내보내기 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.setViewportSize({ width: 1280, height: 900 });
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "chamber.cai.json"));
      await rendered(p);
      /** 파일 패널의 WAV 버튼으로 받아 길이와 최대 진폭을 읽는다. */
      const exportWav = async () => {
        const [d] = await Promise.all([p.waitForEvent("download", { timeout: 60000 }), p.getByRole("button", { name: "WAV(소리)" }).click()]);
        const file = path.join(os.tmpdir(), "e2e-chamber.wav");
        await d.saveAs(file);
        const b = fs.readFileSync(file);
        fs.rmSync(file);
        let peak = 0;
        for (let i = 44; i + 1 < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)) / 32767);
        return { name: d.suggestedFilename(), head: b.toString("latin1", 0, 4) + b.toString("latin1", 8, 12), rate: b.readUInt32LE(24), seconds: (b.length - 44) / b.readUInt32LE(28), peak };
      };
      await p.getByRole("button", { name: "파일" }).click();
      const full = await exportWav();
      // 믹서에서 모두 음소거하면 파일도 무음
      const transport = p.getByRole("group", { name: "재생 제어" });
      await transport.getByRole("button", { name: /^믹서/ }).click();
      const mixer = p.getByRole("group", { name: "파트 믹서" });
      for (const n of await mixer.locator(".mixer-name").allInnerTexts()) await mixer.getByRole("button", { name: `${n} 음소거` }).click();
      const muted = await exportWav();
      await p.close();
      // 4/4 4마디, ♩=72
      const music = (4 * 4 * 60) / 72;
      record(29, "(M5) WAV 내보내기", [
        check("RIFF/WAVE, 44.1 kHz, .wav", full.head === "RIFFWAVE" && full.rate === 44100 && full.name === "Test 4 · Chamber quartet.wav", JSON.stringify(full)),
        check(`길이가 곡(${music.toFixed(1)}초) 이상이고 여운 8초 이내`, full.seconds >= music - 0.01 && full.seconds <= music + 8, String(full.seconds)),
        check("소리가 있고 잘리지 않음", full.peak > 0.05 && full.peak < 1, String(full.peak)),
        check("믹서에서 모두 음소거하면 무음", muted.peak < 0.001, String(muted.peak)),
      ]);
    }

    // ── 30. (실기기) 음길이 아이콘, 화면이 가려질 때 바로 저장 ──
    {
      const p = await ctx.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(URL);
      await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", "piano8.cai.json"));
      await rendered(p);
      const icons = await p.locator(".toolbar .dur svg").count();
      const symbols = await S(p, () => [...document.body.innerText].filter((c) => c.codePointAt(0) >= 0x1d100 && c.codePointAt(0) < 0x1d200).length);
      // 편집 직후(자동 저장 0.6초 전) 화면이 가려진 상황
      const state = await S(p, async () => {
        const store = window.__composer;
        store.setTitle("가려질 때 저장");
        window.dispatchEvent(new Event("pagehide"));
        await new Promise((r) => setTimeout(r, 200));
        return store.state.save;
      });
      await p.reload();
      await rendered(p);
      const title = await S(p, () => window.__composer.project.title);
      await p.close();
      record(30, "(실기기) 음길이 아이콘과 닫기 전 저장", [
        check("음길이 6개를 SVG로 그리고, 음악 기호 글자를 쓰지 않는다", icons === 6 && symbols === 0, `${icons} ${symbols}`),
        check("화면이 가려지면 0.2초 안에 저장된다", state === "saved", state),
        check("다시 열면 바뀐 제목이 남아 있다", title === "가려질 때 저장", title),
      ]);
    }

    // ── 31. (실기기) 홈의 "이어서 작업하기" ──
    {
      // 저장소가 비어 있는 새 컨텍스트
      const fresh = await browser.newContext();
      const p = await fresh.newPage();
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(URL);
      const resume = p.getByRole("button", { name: /^이어서 작업하기/ });
      await p.getByText("저장된 작품이 없습니다").waitFor();
      const empty = await resume.count();
      const open = async (name) => {
        await p.goto(URL);
        await p.locator('input[type="file"]').setInputFiles(path.join(root, "docs/test-scores", name));
        await rendered(p);
        return S(p, () => window.__composer.project.title);
      };
      const first = await open("piano8.cai.json");
      const second = await open("chamber.cai.json");
      await p.goto(URL);
      const after = await resume.innerText();
      // 먼저 만든 작품을 다시 열면 그 작품을 가리킨다
      await p.getByTestId("project-list").getByText(first, { exact: true }).click();
      await rendered(p);
      await p.goto(URL);
      const again = await resume.innerText();
      await resume.click();
      await rendered(p);
      const opened = await S(p, () => window.__composer.project.title);
      await fresh.close();
      record(31, "(실기기) 이어서 작업하기", [
        check("작품이 없으면 버튼이 없다", empty === 0, String(empty)),
        check("마지막에 연 작품 제목이 보인다", after.includes(second) && again.includes(first), `${after} / ${again}`),
        check("누르면 그 작품이 열린다", opened === first, opened),
      ]);
    }

    // 재생 강조 스크린숏 (참고용)
    await key(page2, " ");
    await page2.waitForTimeout(900);
    await shot(page2, "09-playing.png");
    await key(page2, "Escape");

    // 좁은 화면 레이아웃(아이폰 폭 흉내, 실제 Safari 아님)
    const narrow = await ctx.newPage();
    await narrow.setViewportSize({ width: 390, height: 844 });
    await narrow.goto(`${URL}#/edit/${pid}`);
    await rendered(narrow);
    await shot(narrow, "narrow-390px-chromium.png");
    await narrow.close();
  } catch (e) {
    console.error(e);
    results.push({ id: 0, title: "시험 실행 오류", pass: false, checks: [check(String(e.message || e), false)] });
  } finally {
    await browser.close();
    server.kill();
  }
  results.sort((a, b) => a.id - b.id);
  const summary = { date: new Date().toISOString(), browser: `chromium (Playwright ${require(require.resolve("playwright/package.json", { paths: [globalRoot] })).version}), 1280×900`, pageErrors: errors, passed: results.filter((r) => r.pass).length, total: results.length, results };
  fs.writeFileSync(path.join(outDir, "results.json"), JSON.stringify(summary, null, 2));
  console.log(`\n${summary.passed}/${summary.total} 통과. 페이지 오류 ${errors.length}건${errors.length ? ": " + errors.slice(0, 3).join(" | ") : ""}`);
  process.exit(summary.passed === summary.total && errors.length === 0 ? 0 : 1);
})();
