#!/usr/bin/env node
/**
 * 웹앱에 포함되어 배포되는 외부 패키지의 라이선스 점검.
 *
 * 원칙 (사용자 결정): 재배포와 상업적 사용이 허용된 공개 라이선스만 쓴다.
 *  - ALLOWED: 조건이 고지(저작권·라이선스 문구 포함)뿐인 허용형 라이선스
 *  - CONDITIONAL: 재배포·상업 사용은 허용되지만 추가 의무가 있는 라이선스. 패키지별로 명시 승인한 것만 통과.
 *  - 그 밖의 라이선스(GPL, AGPL, CC-BY-NC, 라이선스 없음 등)는 실패.
 *
 * 결과물:
 *  - apps/web/src/third-party.json  (앱의 '오픈소스 라이선스' 화면)
 *  - apps/web/public/THIRD_PARTY_LICENSES.txt  (각 패키지의 라이선스 원문, 배포물에 포함)
 *
 * 사용: node scripts/license-check.mjs   (실패 시 종료 코드 1)
 */
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const ALLOWED = new Set(["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0", "0BSD", "CC0-1.0", "Zlib", "OFL-1.1", "Unlicense"]);

/** 조건부 허용: 패키지 이름 → { license, note, licenseFiles }. 현재 없음 (2026-12-20 Verovio를 OSMD로 교체). */
const CONDITIONAL = {};

/**
 * 다른 패키지의 배포 파일 안에 묶여 들어가 의존성 목록에 나오지 않는 구성요소.
 * OSMD는 VexFlow 1.2.93을 opensheetmusicdisplay.min.js 안에 포함한다.
 */
const BUNDLED = [
  {
    name: "vexflow",
    version: "1.2.93",
    license: "MIT",
    homepage: "https://github.com/0xfe/vexflow/tree/1.2.93",
    note: "opensheetmusicdisplay 파일 안에 포함됨. 악보 기호는 VexFlow에 들어 있는 Gonville 글꼴 윤곽 데이터.",
    licenseFiles: ["docs/licenses/vexflow-1.2.93-LICENSE.txt"],
  },
  {
    name: "Noto Sans KR (부분 글꼴 Composer Sans KR)",
    version: "google/fonts main 2026-12-21",
    license: "OFL-1.1",
    homepage: "https://github.com/google/fonts/tree/main/ofl/notosanskr",
    note: "PDF 내보내기용. 굵기 400 고정, 라틴·한글 음절·자모만 남긴 수정본이라 이름을 바꿨다. 파일 apps/web/public/fonts/",
    licenseFiles: ["apps/web/public/fonts/ComposerSansKR-OFL.txt"],
  },
];

/** SPDX 식 판정: "A OR B"는 하나라도 허용이면 통과, "A AND B"는 모두 허용이어야 통과. */
function allowedExpression(expr) {
  const e = expr.replace(/[()]/g, "").trim();
  if (e.includes(" OR ")) return e.split(" OR ").map((x) => x.trim()).find((x) => allowedExpression(x)) ?? null;
  if (e.includes(" AND ")) return e.split(" AND ").every((x) => allowedExpression(x.trim())) ? e : null;
  return ALLOWED.has(e) ? e : null;
}

const raw = execSync('pnpm --filter "@composer-ai/web..." licenses list --prod --json', { cwd: root, encoding: "utf8" });
const byLicense = JSON.parse(raw);

const packages = [];
const problems = [];
const texts = [];

for (const [license, list] of Object.entries(byLicense)) {
  for (const pkg of list) {
    for (const version of pkg.versions) {
      const cond = CONDITIONAL[pkg.name];
      let note;
      const chosen = allowedExpression(license);
      if (chosen) {
        if (chosen !== license.replace(/[()]/g, "")) note = `${chosen} 조건으로 사용 (선택 가능한 라이선스 중 허용형 선택)`;
      } else if (cond && cond.license === license) {
        note = cond.note;
      } else {
        problems.push(`${pkg.name}@${version}: ${license} — 허용 목록에 없음`);
        continue;
      }
      packages.push({ name: pkg.name, version, license, homepage: pkg.homepage, ...(note ? { note } : {}) });

      // 라이선스 원문 수집
      const dir = pkg.paths[pkg.versions.indexOf(version)] ?? pkg.paths[0];
      let files = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => /^(licen[cs]e|copying|notice)/i.test(f)).map((f) => path.join(dir, f)) : [];
      if (files.length === 0 && cond) files = cond.licenseFiles.map((f) => path.join(root, f));
      // 라이선스 파일이 없으면 README의 License 절(저작권·허가 문구 전문)을 쓴다. 예: isarray 1.0.0
      let readmeLicense = null;
      if (files.length === 0) {
        const readme = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => /^readme/i.test(f)) : undefined;
        const m = readme && /^#+\s*licen[cs]e\b[^\n]*\n([\s\S]+?)(?=^#+\s|(?![\s\S]))/im.exec(fs.readFileSync(path.join(dir, readme), "utf8"));
        if (m && /permission is hereby granted|copyright/i.test(m[1])) readmeLicense = `(${readme}의 License 절)\n${m[1].trim()}`;
      }
      if (files.length === 0 && !readmeLicense) {
        problems.push(`${pkg.name}@${version}: 라이선스 원문 파일을 찾지 못함`);
        continue;
      }
      texts.push(
        `${"=".repeat(78)}\n${pkg.name} ${version} — ${license}\n${pkg.homepage ?? ""}${cond?.source ? `\nSource: ${cond.source}` : ""}\n${"=".repeat(78)}\n\n` +
          (readmeLicense ?? files.map((f) => fs.readFileSync(f, "utf8").trim()).join("\n\n")) +
          "\n\n",
      );
    }
  }
}

for (const b of BUNDLED) {
  packages.push({ name: b.name, version: b.version, license: b.license, homepage: b.homepage, note: b.note });
  texts.push(
    `${"=".repeat(78)}\n${b.name} ${b.version} — ${b.license} (bundled)\n${b.homepage}\n${"=".repeat(78)}\n\n` +
      b.licenseFiles.map((f) => fs.readFileSync(path.join(root, f), "utf8").trim()).join("\n\n") +
      "\n\n",
  );
}
packages.sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(root, "apps/web/src/third-party.json"), JSON.stringify({ generatedBy: "scripts/license-check.mjs", packages }, null, 2) + "\n");
fs.mkdirSync(path.join(root, "apps/web/public"), { recursive: true });
fs.writeFileSync(
  path.join(root, "apps/web/public/THIRD_PARTY_LICENSES.txt"),
  "COMPOSER AI — third-party software included in the web app\n\n" + texts.join(""),
);

for (const p of packages) console.log(`${allowedExpression(p.license) ? "OK  " : "COND"} ${p.name}@${p.version}  ${p.license}${p.note ? `  — ${p.note}` : ""}`);
if (problems.length) {
  console.error(`\n라이선스 점검 실패 ${problems.length}건:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`\n${packages.length}개 패키지 점검 통과 (조건부 ${packages.filter((p) => !allowedExpression(p.license)).length}개).`);
