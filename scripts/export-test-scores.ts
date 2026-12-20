// 표준 테스트 악보를 MusicXML 파일로 내보낸다: pnpm dlx tsx scripts/export-test-scores.ts <출력 폴더>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exportMusicXML, largePiano, TEST_SCORES } from "../packages/io/src/index.js";
import { sequentialIds } from "../packages/score-model/src/index.js";

const dir = process.argv[2] ?? "out";
mkdirSync(dir, { recursive: true });
const all = { ...TEST_SCORES, large: (ids: () => string) => largePiano(120, ids) };
for (const [name, make] of Object.entries(all)) {
  const xml = exportMusicXML(make(sequentialIds(name)));
  writeFileSync(join(dir, `${name}.musicxml`), xml);
  console.log(name, xml.length);
}
