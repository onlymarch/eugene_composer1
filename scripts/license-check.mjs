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

/** 조건부 허용: 패키지 이름 → { license, note }. 의무를 지키는 방식이 앱에 구현되어 있어야 한다. */
const CONDITIONAL = {
  verovio: {
    license: "LGPL-3.0-only",
    note: "LGPL-3.0: 수정하지 않은 별도 파일(WASM·JS 모듈)로 불러옴. 라이선스 원문(GPL-3.0 + LGPL-3.0)과 소스 위치를 함께 배포. 사용자가 다른 버전으로 교체 가능. 내장 글꼴(Leipzig·Bravura·Tinos)은 SIL OFL 1.1 (Verovio fonts/README 기준).",
    licenseFiles: [
      "docs/licenses/verovio-6.5.0-COPYING.LESSER.txt",
      "docs/licenses/verovio-6.5.0-COPYING.txt",
      "docs/licenses/verovio-6.5.0-fonts-README.md",
      "docs/licenses/OFL-1.1-bravura.txt",
    ],
    source: "https://github.com/rism-digital/verovio/tree/version-6.5.0",
  },
};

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
      if (ALLOWED.has(license)) {
        // 허용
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
      if (files.length === 0) {
        problems.push(`${pkg.name}@${version}: 라이선스 원문 파일을 찾지 못함`);
        continue;
      }
      texts.push(
        `${"=".repeat(78)}\n${pkg.name} ${version} — ${license}\n${pkg.homepage ?? ""}${cond?.source ? `\nSource: ${cond.source}` : ""}\n${"=".repeat(78)}\n\n` +
          files.map((f) => fs.readFileSync(f, "utf8").trim()).join("\n\n") +
          "\n\n",
      );
    }
  }
}

packages.sort((a, b) => a.name.localeCompare(b.name));
fs.writeFileSync(path.join(root, "apps/web/src/third-party.json"), JSON.stringify({ generatedBy: "scripts/license-check.mjs", packages }, null, 2) + "\n");
fs.mkdirSync(path.join(root, "apps/web/public"), { recursive: true });
fs.writeFileSync(
  path.join(root, "apps/web/public/THIRD_PARTY_LICENSES.txt"),
  "COMPOSER AI — third-party software included in the web app\n\n" + texts.join(""),
);

for (const p of packages) console.log(`${ALLOWED.has(p.license) ? "OK  " : "COND"} ${p.name}@${p.version}  ${p.license}`);
if (problems.length) {
  console.error(`\n라이선스 점검 실패 ${problems.length}건:`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`\n${packages.length}개 패키지 점검 통과 (조건부 ${packages.filter((p) => !ALLOWED.has(p.license)).length}개).`);
