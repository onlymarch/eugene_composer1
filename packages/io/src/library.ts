import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

/**
 * 작품 보관함 (M4 작품 관리): 전체 백업 파일 형식, 백업 복원 계획, 버전 기록 정리 규칙.
 * 저장소(IndexedDB)와 화면은 웹앱에 있고, 여기에는 브라우저 없이 시험할 수 있는 순수 함수만 둔다.
 *
 * 백업 파일(.zip):
 *   manifest.json                     { format, formatVersion, createdAt, projects[], versions[] }
 *   projects/<id>.cai.json            프로젝트 파일 (파일 내보내기와 같은 형식)
 *   versions/<versionId>.cai.json     버전 기록 하나
 * 프로젝트 파일 형식을 그대로 담아 백업을 풀지 않고도 각 작품을 따로 열 수 있다.
 */

export const BACKUP_FORMAT = "composer-ai-backup";
export const BACKUP_FORMAT_VERSION = 1;

/** 보관함 정보: 프로젝트 파일 밖에 두는 정리용 정보. */
export interface LibraryMeta {
  id: string;
  title: string;
  updatedAt: string;
  revision: number;
  folder?: string;
  tags?: string[];
  /** 휴지통에 넣은 시각. 없으면 휴지통 밖. */
  deletedAt?: string;
}

export type VersionKind = "manual" | "auto" | "before-restore";
export interface VersionMeta {
  id: string;
  projectId: string;
  createdAt: string;
  kind: VersionKind;
  label: string;
  revision: number;
}

export interface BackupEntry extends LibraryMeta {
  json: string;
}
export interface BackupVersion extends VersionMeta {
  json: string;
}
export interface Backup {
  createdAt: string;
  projects: BackupEntry[];
  versions: BackupVersion[];
}

export class BackupError extends Error {}

export function writeBackup(b: Backup): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const manifest = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    createdAt: b.createdAt,
    projects: b.projects.map(({ json: _j, ...m }) => ({ ...m, file: `projects/${m.id}.cai.json` })),
    versions: b.versions.map(({ json: _j, ...m }) => ({ ...m, file: `versions/${m.id}.cai.json` })),
  };
  files["manifest.json"] = strToU8(JSON.stringify(manifest, null, 2));
  for (const p of b.projects) files[`projects/${p.id}.cai.json`] = strToU8(p.json);
  for (const v of b.versions) files[`versions/${v.id}.cai.json`] = strToU8(v.json);
  return zipSync(files, { level: 6 });
}

/** zip 안에 manifest.json이 있고 형식 이름이 맞으면 백업 파일로 본다 (MXL도 zip이라 구별이 필요하다). */
export function isBackup(bytes: Uint8Array): boolean {
  try {
    const z = unzipSync(bytes, { filter: (f) => f.name === "manifest.json" });
    const m = z["manifest.json"];
    return !!m && JSON.parse(strFromU8(m)).format === BACKUP_FORMAT;
  } catch {
    return false;
  }
}

const str = (v: unknown, what: string): string => {
  if (typeof v !== "string" || !v) throw new BackupError(`백업 목록의 ${what} 값이 올바르지 않습니다.`);
  return v;
};

export function readBackup(bytes: Uint8Array): Backup {
  let z: Record<string, Uint8Array>;
  try {
    z = unzipSync(bytes);
  } catch (e) {
    throw new BackupError(`zip 파일을 풀 수 없습니다: ${(e as Error).message}`);
  }
  const mf = z["manifest.json"];
  if (!mf) throw new BackupError("백업 목록(manifest.json)이 없습니다.");
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let m: any;
  try {
    m = JSON.parse(strFromU8(mf));
  } catch {
    throw new BackupError("백업 목록(manifest.json)을 읽을 수 없습니다.");
  }
  if (m.format !== BACKUP_FORMAT) throw new BackupError("COMPOSER AI 백업 파일이 아닙니다.");
  if (typeof m.formatVersion !== "number" || m.formatVersion > BACKUP_FORMAT_VERSION)
    throw new BackupError(`더 새 버전의 앱이 만든 백업입니다 (형식 ${m.formatVersion}). 앱을 새로 고친 뒤 다시 시도하세요.`);
  const file = (name: unknown) => {
    const data = z[str(name, "file")];
    if (!data) throw new BackupError(`백업 안에 ${String(name)} 파일이 없습니다.`);
    return strFromU8(data);
  };
  const projects: BackupEntry[] = (Array.isArray(m.projects) ? m.projects : []).map((p: Record<string, unknown>) => ({
    id: str(p.id, "id"),
    title: typeof p.title === "string" ? p.title : "",
    updatedAt: str(p.updatedAt, "updatedAt"),
    revision: typeof p.revision === "number" ? p.revision : 0,
    ...(typeof p.folder === "string" && p.folder ? { folder: p.folder } : {}),
    ...(Array.isArray(p.tags) ? { tags: normalizeTags(p.tags.filter((t): t is string => typeof t === "string")) } : {}),
    ...(typeof p.deletedAt === "string" ? { deletedAt: p.deletedAt } : {}),
    json: file(p.file),
  }));
  const versions: BackupVersion[] = (Array.isArray(m.versions) ? m.versions : []).map((v: Record<string, unknown>) => ({
    id: str(v.id, "id"),
    projectId: str(v.projectId, "projectId"),
    createdAt: str(v.createdAt, "createdAt"),
    kind: v.kind === "manual" || v.kind === "before-restore" ? v.kind : "auto",
    label: typeof v.label === "string" ? v.label : "",
    revision: typeof v.revision === "number" ? v.revision : 0,
    json: file(v.file),
  }));
  return { createdAt: typeof m.createdAt === "string" ? m.createdAt : "", projects, versions };
}

/**
 * 백업 복원 계획. 이 브라우저에 있는 작품은 절대 덮어쓰지 않는다.
 * - 같은 ID가 없으면 그대로 추가한다.
 * - 같은 ID가 있고 내용 시점(updatedAt·revision)이 같으면 이미 있는 것으로 보고 건너뛴다.
 * - 같은 ID가 있는데 내용이 다르면 새 ID의 사본("(백업본)")으로 추가한다.
 * - 버전 기록은 작품을 따라간다(사본이면 새 ID로). 같은 버전 ID가 이미 있으면 건너뛴다.
 */
export interface RestorePlan {
  add: BackupEntry[];
  copies: { entry: BackupEntry; newId: string }[];
  skip: BackupEntry[];
  versions: BackupVersion[];
}
export function planRestore(
  backup: Backup,
  existing: { projects: Pick<LibraryMeta, "id" | "updatedAt" | "revision">[]; versionIds: Set<string> },
  newId: () => string,
): RestorePlan {
  const have = new Map(existing.projects.map((p) => [p.id, p]));
  const plan: RestorePlan = { add: [], copies: [], skip: [], versions: [] };
  const idMap = new Map<string, string>();
  for (const e of backup.projects) {
    const cur = have.get(e.id);
    if (!cur) {
      plan.add.push(e);
      idMap.set(e.id, e.id);
    } else if (cur.updatedAt === e.updatedAt && cur.revision === e.revision) {
      plan.skip.push(e);
      idMap.set(e.id, e.id);
    } else {
      const id = newId();
      plan.copies.push({ entry: e, newId: id });
      idMap.set(e.id, id);
    }
  }
  for (const v of backup.versions) {
    const pid = idMap.get(v.projectId);
    if (!pid) continue; // 작품 없는 버전은 버린다
    if (pid === v.projectId && existing.versionIds.has(v.id)) continue;
    plan.versions.push(pid === v.projectId ? v : { ...v, id: newId(), projectId: pid });
  }
  return plan;
}

/** 자동 버전 기록 규칙 */
export const AUTO_VERSION_INTERVAL_MS = 10 * 60 * 1000;
export const AUTO_VERSION_KEEP = 20;
export const MANUAL_VERSION_KEEP = 100;

/**
 * 자동 버전을 지금 남길지. 마지막 버전과 내용(revision)이 같으면 남기지 않는다.
 * 마지막 버전이 없거나 간격이 지났으면 남긴다. 작품을 열 때는 간격 0으로 부른다.
 */
export function shouldAutoVersion(
  last: Pick<VersionMeta, "createdAt" | "revision"> | undefined,
  revision: number,
  now: Date,
  intervalMs = AUTO_VERSION_INTERVAL_MS,
): boolean {
  if (!last) return true;
  if (last.revision === revision) return false;
  return now.getTime() - new Date(last.createdAt).getTime() >= intervalMs;
}

/** 지울 버전 ID: 자동(되돌리기 전 포함)은 최근 AUTO_VERSION_KEEP개, 수동은 MANUAL_VERSION_KEEP개만 남긴다. */
export function versionsToPrune(versions: VersionMeta[]): string[] {
  const newest = [...versions].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const auto = newest.filter((v) => v.kind !== "manual").slice(AUTO_VERSION_KEEP);
  const manual = newest.filter((v) => v.kind === "manual").slice(MANUAL_VERSION_KEEP);
  return [...auto, ...manual].map((v) => v.id);
}

/** 태그: 앞뒤 공백·'#' 제거, 빈 것·중복 제거, 최대 20개·각 30자. */
export function normalizeTags(tags: string[]): string[] {
  const out: string[] = [];
  for (const t of tags) {
    const s = t.trim().replace(/^#+/, "").trim().slice(0, 30);
    if (s && !out.some((o) => o.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.slice(0, 20);
}
export const parseTags = (text: string) => normalizeTags(text.split(/[,，]/));

export function normalizeFolder(name: string): string | undefined {
  const s = name.trim().replace(/\s+/g, " ").slice(0, 40);
  return s || undefined;
}

/** 보관함 검색: 제목·폴더·태그. "#태그"로 쓰면 태그만 찾는다. 여러 낱말은 모두 맞아야 한다. */
export function matchesQuery(m: Pick<LibraryMeta, "title" | "folder" | "tags">, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return words.every((w) => {
    const tags = (m.tags ?? []).map((t) => t.toLowerCase());
    if (w.startsWith("#")) return tags.includes(w.slice(1));
    return m.title.toLowerCase().includes(w) || (m.folder ?? "").toLowerCase().includes(w) || tags.some((t) => t.includes(w));
  });
}

/** 휴지통 보관 기간. 지나면 홈 화면을 열 때 완전히 지운다. */
export const TRASH_DAYS = 30;
export const trashExpired = (deletedAt: string, now: Date) => now.getTime() - new Date(deletedAt).getTime() > TRASH_DAYS * 86400000;
