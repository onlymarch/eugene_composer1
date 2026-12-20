// 렌더러 비교 실행기: vite preview로 dist를 띄운 뒤 Playwright로 각 조합을 측정한다.
// 사용: node run-spike.mjs <결과 폴더> [반복 횟수]
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const outDir = process.argv[2] ?? "results";
const repeats = Number(process.argv[3] ?? 1);
mkdirSync(outDir, { recursive: true });
const server = spawn("node_modules/.bin/vite", ["preview", "--port", "4179", "--strictPort"], { stdio: "pipe" });
await new Promise((r) => server.stdout.on("data", (d) => String(d).replace(/\x1b\[[0-9;]*m/g, "").includes(":4179") && r()));

const renderers = ["vexflow", "osmd", "verovio"];
const scores = ["piano8", "keyTime", "rhythms", "chamber", "large"];
const browser = await chromium.launch();
const all = [];
try {
  for (let rep = 0; rep < repeats; rep++)
    for (const score of scores)
      for (const renderer of renderers) {
        const page = await browser.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
        const consoleErrors = [];
        page.on("console", (m) => m.type() === "error" && consoleErrors.push(m.text()));
        page.on("pageerror", (e) => consoleErrors.push(String(e)));
        await page.goto(`http://localhost:4179/?renderer=${renderer}&score=${score}`);
        await page.waitForFunction(() => document.title === "done", null, { timeout: 180000 });
        const result = await page.evaluate(() => window.__result);
        result.consoleErrors = consoleErrors.slice(0, 5);
        result.repeat = rep;
        all.push(result);
        if (rep === 0 && score !== "large")
          await page.locator("#score").screenshot({ path: join(outDir, `${score}-${renderer}.png`) });
        if (rep === 0 && score === "large")
          await page.screenshot({ path: join(outDir, `${score}-${renderer}.png`) });
        console.log(JSON.stringify(result));
        await page.close();
      }
} finally {
  await browser.close();
  server.kill();
}
writeFileSync(join(outDir, "results.json"), JSON.stringify(all, null, 2));
process.exit(0);
