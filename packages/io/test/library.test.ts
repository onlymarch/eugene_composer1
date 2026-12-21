import { zipSync, strToU8 } from "fflate";
import { describe, expect, it } from "vitest";
import {
  AUTO_VERSION_INTERVAL_MS,
  type Backup,
  BackupError,
  isBackup,
  matchesQuery,
  normalizeFolder,
  parseTags,
  planRestore,
  readBackup,
  shouldAutoVersion,
  trashExpired,
  versionsToPrune,
  type VersionMeta,
  writeBackup,
  writeMxl,
} from "../src/index.js";

const backup: Backup = {
  createdAt: "2026-12-21T00:00:00.000Z",
  projects: [
    { id: "a", title: "봄", updatedAt: "2026-12-20T00:00:00.000Z", revision: 3, folder: "숙제", tags: ["피아노", "연습"], json: '{"format":"composer-ai-project","x":"봄"}' },
    { id: "b", title: "여름", updatedAt: "2026-12-19T00:00:00.000Z", revision: 1, deletedAt: "2026-12-20T01:00:00.000Z", json: '{"x":"여름"}' },
  ],
  versions: [
    { id: "v1", projectId: "a", createdAt: "2026-12-20T00:00:00.000Z", kind: "manual", label: "1차 완성", revision: 2, json: '{"v":1}' },
    { id: "v2", projectId: "b", createdAt: "2026-12-19T00:00:00.000Z", kind: "auto", label: "", revision: 1, json: '{"v":2}' },
    { id: "v3", projectId: "zz", createdAt: "2026-12-19T00:00:00.000Z", kind: "auto", label: "", revision: 1, json: '{"v":3}' },
  ],
};

describe("전체 백업 파일", () => {
  it("쓰고 읽으면 내용이 같다 (한글 포함)", () => {
    const bytes = writeBackup(backup);
    expect(isBackup(bytes)).toBe(true);
    expect(readBackup(bytes)).toEqual(backup);
  });
  it("MXL·깨진 파일·다른 형식은 백업으로 보지 않는다", () => {
    expect(isBackup(writeMxl("<score-partwise/>"))).toBe(false);
    expect(isBackup(new Uint8Array([1, 2, 3]))).toBe(false);
    const other = zipSync({ "manifest.json": strToU8('{"format":"other"}') });
    expect(isBackup(other)).toBe(false);
    expect(() => readBackup(other)).toThrow(BackupError);
    expect(() => readBackup(new Uint8Array([1, 2, 3]))).toThrow(BackupError);
  });
  it("목록에 있는데 파일이 빠졌거나 형식 버전이 더 새로우면 알린다", () => {
    const missing = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "composer-ai-backup", formatVersion: 1, projects: [{ id: "a", updatedAt: "x", file: "projects/a.cai.json" }] })) });
    expect(() => readBackup(missing)).toThrow(/없습니다/);
    const newer = zipSync({ "manifest.json": strToU8(JSON.stringify({ format: "composer-ai-backup", formatVersion: 99 })) });
    expect(() => readBackup(newer)).toThrow(/더 새 버전/);
  });
});

describe("백업 복원 계획", () => {
  let n = 0;
  const newId = () => `new${++n}`;
  it("없는 작품은 추가, 같은 시점은 건너뜀, 다른 내용은 사본. 덮어쓰지 않는다", () => {
    n = 0;
    const plan = planRestore(
      backup,
      { projects: [{ id: "a", updatedAt: "2026-12-21T00:00:00.000Z", revision: 9 }], versionIds: new Set(["v1"]) },
      newId,
    );
    expect(plan.add.map((e) => e.id)).toEqual(["b"]);
    expect(plan.copies).toEqual([{ entry: backup.projects[0], newId: "new1" }]);
    expect(plan.skip).toEqual([]);
    // a의 버전은 사본 ID로 옮겨 새 ID를 받는다. 작품 없는 버전(zz)은 버린다.
    expect(plan.versions.map((v) => [v.id, v.projectId])).toEqual([["new2", "new1"], ["v2", "b"]]);
  });
  it("같은 백업을 두 번 복원하면 두 번째는 모두 건너뛴다", () => {
    const plan = planRestore(
      backup,
      { projects: backup.projects.map(({ id, updatedAt, revision }) => ({ id, updatedAt, revision })), versionIds: new Set(["v1", "v2"]) },
      newId,
    );
    expect(plan.add).toEqual([]);
    expect(plan.copies).toEqual([]);
    expect(plan.skip.length).toBe(2);
    expect(plan.versions).toEqual([]);
  });
});

describe("버전 기록 규칙", () => {
  const t0 = new Date("2026-12-21T10:00:00.000Z");
  it("처음이거나 간격이 지났고 내용이 바뀌었을 때만 자동 버전을 남긴다", () => {
    expect(shouldAutoVersion(undefined, 0, t0)).toBe(true);
    const last = { createdAt: t0.toISOString(), revision: 5 };
    expect(shouldAutoVersion(last, 5, new Date(t0.getTime() + 2 * AUTO_VERSION_INTERVAL_MS))).toBe(false);
    expect(shouldAutoVersion(last, 6, new Date(t0.getTime() + AUTO_VERSION_INTERVAL_MS - 1))).toBe(false);
    expect(shouldAutoVersion(last, 6, new Date(t0.getTime() + AUTO_VERSION_INTERVAL_MS))).toBe(true);
    // 작품을 열 때(간격 0): 내용이 바뀌었으면 바로 남긴다
    expect(shouldAutoVersion(last, 6, t0, 0)).toBe(true);
    expect(shouldAutoVersion(last, 5, t0, 0)).toBe(false);
  });
  it("자동은 최근 20개, 수동은 100개만 남긴다", () => {
    const vs: VersionMeta[] = [];
    for (let i = 0; i < 25; i++) vs.push({ id: `a${i}`, projectId: "p", createdAt: new Date(t0.getTime() + i * 1000).toISOString(), kind: i % 5 === 0 ? "before-restore" : "auto", label: "", revision: i });
    for (let i = 0; i < 3; i++) vs.push({ id: `m${i}`, projectId: "p", createdAt: new Date(t0.getTime() - i).toISOString(), kind: "manual", label: "", revision: i });
    expect(versionsToPrune(vs).sort()).toEqual(["a0", "a1", "a2", "a3", "a4"]);
  });
});

describe("폴더·태그·검색·휴지통", () => {
  it("태그는 '#'·공백·중복(대소문자 무시)을 정리한다", () => {
    expect(parseTags(" #피아노, 연습 ,,Piano, piano，숙제 ")).toEqual(["피아노", "연습", "Piano", "숙제"]);
    expect(normalizeFolder("  학교   숙제 ")).toBe("학교 숙제");
    expect(normalizeFolder("   ")).toBeUndefined();
  });
  it("검색은 제목·폴더·태그, '#태그'는 태그 정확히 일치", () => {
    const m = { title: "봄의 노래", folder: "숙제", tags: ["피아노", "연습곡"] };
    expect(matchesQuery(m, "봄")).toBe(true);
    expect(matchesQuery(m, "숙제 노래")).toBe(true);
    expect(matchesQuery(m, "연습")).toBe(true);
    expect(matchesQuery(m, "#연습")).toBe(false);
    expect(matchesQuery(m, "#연습곡")).toBe(true);
    expect(matchesQuery(m, "여름")).toBe(false);
  });
  it("휴지통은 30일이 지나면 만료", () => {
    const d = "2026-12-01T00:00:00.000Z";
    expect(trashExpired(d, new Date("2026-12-30T00:00:00.000Z"))).toBe(false);
    expect(trashExpired(d, new Date("2027-01-01T00:00:00.000Z"))).toBe(true);
  });
});
