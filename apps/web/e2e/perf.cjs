// 큰 악보 성능 측정 (M3-c 목표: 120마디 피아노 악보 편집 후 다시 그리기 300ms 이내).
// 사용: pnpm --filter web build && node apps/web/e2e/perf.cjs [마디 수=120] [반복=8]
// 측정 구간: 편집 명령 실행 직전 ~ 새 리비전의 배치 정보(window.__layout)가 준비된 시점.
//   여기에는 MusicXML 생성, OSMD 읽기·그리기, 화면 ID 매핑이 모두 들어간다.
// 환경: 이 스크립트를 돌린 기계의 헤드리스 Chromium. 실제 기기(특히 iPhone Safari) 속도와 다를 수 있다.
const { execSync, spawn } = require("node:child_process");
const path = require("node:path");
const globalRoot = execSync("npm root -g").toString().trim();
const { chromium } = require(require.resolve("playwright", { paths: [globalRoot] }));
const web = path.resolve(__dirname, "..");
const PORT = 4182;
const MEASURES = Number(process.argv[2] || 120);
const REPEAT = Number(process.argv[3] || 8);

(async () => {
  const server = spawn(path.join(web, "node_modules/.bin/vite"), ["preview", "--port", String(PORT), "--strictPort"], { cwd: web, stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 1500));
  const browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  try {
    await page.goto(`http://localhost:${PORT}/`);
    await page.getByRole("button", { name: "＋ 새 작품" }).click();
    await page.getByLabel("제목").fill("성능 측정");
    await page.getByLabel("마디 수").fill(String(MEASURES));
    await page.getByRole("button", { name: "만들기" }).click();
    await page.waitForFunction(() => window.__composer && window.__layout);
    // 오른손 8분음표 8개, 왼손 2분음표 화음 2개씩 채운다 (시험 악보 largePiano와 같은 밀도).
    const filled = await page.evaluate(() => {
      const s = window.__composer;
      const p = s.state.editor.project;
      const [rh, lh] = p.parts[0].staves.map((st) => st.voices[0].id);
      let k = 0;
      const id = () => `perf${k++}`;
      const rot = ["C5", "E5", "G5", "C6", "B4", "D5", "F5", "A5"];
      const gcd = (a, b) => (b ? gcd(b, a % b) : a);
      const fr = (n, d) => (n === 0 ? { n: 0, d: 1 } : { n: n / gcd(n, d), d: d / gcd(n, d) });
      const pitch = (x) => ({ step: x[0], alter: 0, octave: Number(x.slice(1)) });
      const cmds = [];
      p.measures.forEach((m, i) => {
        for (let j = 0; j < 8; j++)
          cmds.push({ type: "insertEvent", voiceId: rh, event: { id: id(), kind: "chord", position: { measureId: m.id, offset: fr(j, 8) }, duration: { value: "eighth", dots: 0 }, notes: [{ id: id(), pitch: pitch(rot[(i + j) % 8]) }] } });
        for (let j = 0; j < 2; j++)
          cmds.push({ type: "insertEvent", voiceId: lh, event: { id: id(), kind: "chord", position: { measureId: m.id, offset: fr(j, 2) }, duration: { value: "half", dots: 0 }, notes: [{ id: id(), pitch: pitch("C3") }, { id: id(), pitch: pitch("G3") }] } });
      });
      return s.run(cmds, "채우기");
    });
    if (!filled) throw new Error(`악보를 채우지 못했습니다: ${await page.evaluate(() => JSON.stringify(window.__composer.state.message).slice(0, 200))}`);
    await page.waitForFunction(() => window.__layoutRevision === window.__composer.state.editor.project.revision, null, { timeout: 60000 });
    const times = [];
    for (let i = 0; i < REPEAT; i++) {
      const ms = await page.evaluate(
        (i) =>
          new Promise((resolve) => {
            const s = window.__composer;
            const p = s.state.editor.project;
            const m = p.measures[(i * 13) % p.measures.length];
            const ev = p.parts[0].staves[0].voices[0].events.find((e) => e.position.measureId === m.id && e.kind === "chord");
            s.set({ selection: [ev.id] });
            const t0 = performance.now();
            s.shiftSelection(i % 2 ? -1 : 1);
            const want = s.state.editor.project.revision;
            const poll = () => (window.__layoutRevision === want ? resolve(performance.now() - t0) : setTimeout(poll, 2));
            poll();
          }),
        i,
      );
      times.push(Math.round(ms));
    }
    const sorted = [...times].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const notes = await page.evaluate(() => window.__layout.mappedIds().length);
    console.log(JSON.stringify({ measures: MEASURES, mappedIds: notes, ms: times, median, max: sorted.at(-1), target: 300, pass: median <= 300 }));
  } finally {
    await browser.close();
    server.kill();
  }
})();
