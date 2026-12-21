import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { sequentialIds, serializeProject } from "@composer-ai/score-model";
import { exportMusicXML, TEST_SCORES } from "../src/index.js";

/**
 * 시험 악보 고정 파일 (docs/test-scores). 브라우저 시험(겹침 검사·가져오기)과 다른 프로그램 호환 확인에 쓴다.
 * 내보내기를 바꾸면 이 시험이 실패한다: UPDATE_FIXTURES=1 pnpm --filter @composer-ai/io test 로 다시 만든다.
 */
const dir = join(dirname(fileURLToPath(import.meta.url)), "../../../docs/test-scores");
const update = process.env.UPDATE_FIXTURES === "1";

describe("시험 악보 고정 파일", () => {
  if (update) mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries(TEST_SCORES)) {
    it(`${name}: .cai.json·.musicxml이 최신`, () => {
      const p = make(sequentialIds(name));
      const files = { [`${name}.cai.json`]: serializeProject(p), [`${name}.musicxml`]: exportMusicXML(p) };
      for (const [f, text] of Object.entries(files)) {
        const path = join(dir, f);
        if (update) writeFileSync(path, text);
        expect(existsSync(path), `${f} 없음 — UPDATE_FIXTURES=1로 만드세요`).toBe(true);
        expect(readFileSync(path, "utf8")).toBe(text);
      }
    });
  }
});
