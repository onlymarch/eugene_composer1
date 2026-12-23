import {
  type Backup,
  type LibraryMeta,
  planRestore,
  shouldAutoVersion,
  trashExpired,
  type VersionKind,
  type VersionMeta,
  versionsToPrune,
} from "@composer-ai/io";
import { parseProject, type Project, randomId, serializeProject } from "@composer-ai/score-model";

/**
 * 브라우저 안 저장소(IndexedDB). 서버로 보내지 않는다.
 * 레코드에는 직렬화된 프로젝트 파일(JSON 문자열)을 그대로 담아
 * "저장 후 다시 열기"가 파일 내보내기·가져오기와 같은 경로(serialize/parse)를 거치게 한다.
 *
 * DB 판 2 (M4 작품 관리):
 * - projects: 폴더·태그·휴지통(deletedAt)·revision을 함께 둔다. 판 1 레코드는 그대로 읽힌다(빈 값).
 * - versions: 버전 기록. 작품마다 수동 저장 지점과 자동 기록(작품을 열 때, 10분마다, 되돌리기 직전).
 */
export interface ProjectRecord extends LibraryMeta {
  mode: Project["mode"];
  json: string;
}
export type ProjectRow = Omit<ProjectRecord, "json">;
export interface VersionRecord extends VersionMeta {
  json: string;
}

const DB = "composer-ai";
const PROJECTS = "projects";
const VERSIONS = "versions";

let asked = false;
/** 저장 공간이 모자라거나 오래 안 쓸 때 브라우저가 작품을 지우지 않도록 요청한다. 들어주는지는 브라우저가 정한다. */
function askToKeep() {
  if (asked) return;
  asked = true;
  void navigator.storage?.persist?.().catch(() => {});
}

function open(): Promise<IDBDatabase> {
  askToKeep();
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(PROJECTS)) db.createObjectStore(PROJECTS, { keyPath: "id" });
      if (!db.objectStoreNames.contains(VERSIONS)) db.createObjectStore(VERSIONS, { keyPath: "id" }).createIndex("projectId", "projectId");
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error("다른 탭이 이전 판 저장소를 쓰고 있습니다. 다른 탭을 닫고 새로 고치세요."));
  });
}

/** 여러 저장 칸을 한 트랜잭션으로 다룬다. 하나라도 실패하면 모두 취소된다. */
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => T | Promise<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let out: T;
    Promise.resolve(fn(t)).then((v) => (out = v), (e) => {
      t.abort();
      reject(e);
    });
    t.oncomplete = () => {
      db.close();
      resolve(out);
    };
    t.onerror = t.onabort = () => {
      db.close();
      reject(t.error ?? new Error("저장소 작업이 취소되었습니다."));
    };
  });
}
const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const strip = ({ json: _j, ...r }: ProjectRecord): ProjectRow => ({ ...r, revision: r.revision ?? 0 });

// ───────────── 작품 ─────────────

const LAST = "composer-ai:last-opened";

/** 마지막에 연 작품을 적어 둔다. 저장이 막힌 환경에서는 조용히 넘어간다. */
export function rememberOpened(id: string) {
  try {
    localStorage.setItem(LAST, id);
  } catch {
    /* 저장할 수 없으면 가장 최근에 고친 작품을 쓴다 */
  }
}

export function lastOpened(): string | null {
  try {
    return localStorage.getItem(LAST);
  } catch {
    return null;
  }
}

/** 작품 목록(휴지통 포함). 30일이 지난 휴지통 작품은 이때 완전히 지운다. */
export async function listProjects(now = new Date()): Promise<ProjectRow[]> {
  const all = await tx([PROJECTS], "readonly", (t) => req(t.objectStore(PROJECTS).getAll() as IDBRequest<ProjectRecord[]>));
  const expired = all.filter((r) => r.deletedAt && trashExpired(r.deletedAt, now));
  for (const r of expired) await deleteProject(r.id);
  return all
    .filter((r) => !expired.includes(r))
    .map(strip)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

async function getRecord(id: string): Promise<ProjectRecord | undefined> {
  return tx([PROJECTS], "readonly", (t) => req(t.objectStore(PROJECTS).get(id) as IDBRequest<ProjectRecord | undefined>));
}

/** 작품 내용 저장. 폴더·태그·휴지통 정보는 지금 값을 지킨다. */
export async function saveProject(p: Project, meta: Partial<Pick<LibraryMeta, "folder" | "tags">> = {}): Promise<void> {
  await tx([PROJECTS], "readwrite", async (t) => {
    const s = t.objectStore(PROJECTS);
    const cur = (await req(s.get(p.id))) as ProjectRecord | undefined;
    const rec: ProjectRecord = {
      ...(cur ? { folder: cur.folder, tags: cur.tags, deletedAt: cur.deletedAt } : {}),
      ...meta,
      id: p.id,
      title: p.title,
      mode: p.mode,
      updatedAt: p.updatedAt,
      revision: p.revision,
      json: serializeProject(p),
    };
    await req(s.put(rec));
  });
}

/** 폴더·태그·휴지통만 바꾼다 (작품 내용·수정 시각은 그대로). */
export async function updateMeta(id: string, patch: Partial<Pick<LibraryMeta, "folder" | "tags" | "deletedAt">>): Promise<void> {
  await tx([PROJECTS], "readwrite", async (t) => {
    const s = t.objectStore(PROJECTS);
    const cur = (await req(s.get(id))) as ProjectRecord | undefined;
    if (!cur) throw new Error("작품을 찾을 수 없습니다.");
    const next: ProjectRecord = { ...cur, ...patch };
    for (const k of ["folder", "deletedAt"] as const) if (next[k] === undefined) delete next[k];
    if (next.tags && !next.tags.length) delete next.tags;
    await req(s.put(next));
  });
}

export async function loadProjectText(id: string): Promise<string | null> {
  return (await getRecord(id))?.json ?? null;
}

export async function loadProject(id: string): Promise<Project | null> {
  const text = await loadProjectText(id);
  return text ? parseProject(text).project : null;
}

/** 완전 삭제: 작품과 버전 기록을 모두 지운다. 보통은 휴지통(updateMeta deletedAt)을 거친다. */
export async function deleteProject(id: string): Promise<void> {
  await tx([PROJECTS, VERSIONS], "readwrite", async (t) => {
    await req(t.objectStore(PROJECTS).delete(id));
    const vs = t.objectStore(VERSIONS);
    const keys = await req(vs.index("projectId").getAllKeys(id));
    for (const k of keys) await req(vs.delete(k));
  });
}

// ───────────── 버전 기록 ─────────────

export async function listVersions(projectId: string): Promise<VersionMeta[]> {
  const all = await tx([VERSIONS], "readonly", (t) => req(t.objectStore(VERSIONS).index("projectId").getAll(projectId) as IDBRequest<VersionRecord[]>));
  return all.map(({ json: _j, ...v }) => v).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function loadVersion(id: string): Promise<Project | null> {
  const v = await tx([VERSIONS], "readonly", (t) => req(t.objectStore(VERSIONS).get(id) as IDBRequest<VersionRecord | undefined>));
  return v ? parseProject(v.json).project : null;
}

/** 버전을 남기고 오래된 기록을 정리한다. */
export async function addVersion(p: Project, kind: VersionKind, label = "", now = new Date()): Promise<VersionMeta> {
  const v: VersionRecord = { id: randomId(), projectId: p.id, createdAt: now.toISOString(), kind, label: label.trim().slice(0, 60), revision: p.revision, json: serializeProject(p) };
  await tx([VERSIONS], "readwrite", async (t) => {
    const s = t.objectStore(VERSIONS);
    await req(s.put(v));
    const all = (await req(s.index("projectId").getAll(p.id))) as VersionRecord[];
    for (const id of versionsToPrune(all)) await req(s.delete(id));
  });
  const { json: _j, ...meta } = v;
  return meta;
}

/**
 * 자동 버전: 마지막 버전 뒤로 내용이 바뀌었고 간격이 지났을 때만 남긴다. 남겼으면 true.
 * onOpen이면 간격을 보지 않는다 (작품을 연 시점의 상태를 남긴다).
 */
export async function maybeAutoVersion(p: Project, opts: { onOpen?: boolean; now?: Date } = {}): Promise<boolean> {
  const now = opts.now ?? new Date();
  const [last] = await listVersions(p.id);
  if (!shouldAutoVersion(last, p.revision, now, opts.onOpen ? 0 : undefined)) return false;
  await addVersion(p, "auto", "", now);
  return true;
}

export async function deleteVersion(id: string): Promise<void> {
  await tx([VERSIONS], "readwrite", (t) => req(t.objectStore(VERSIONS).delete(id)));
}

// ───────────── 전체 백업·복원 ─────────────

export async function collectBackup(now = new Date()): Promise<Backup> {
  return tx([PROJECTS, VERSIONS], "readonly", async (t) => {
    const projects = (await req(t.objectStore(PROJECTS).getAll())) as ProjectRecord[];
    const versions = (await req(t.objectStore(VERSIONS).getAll())) as VersionRecord[];
    return {
      createdAt: now.toISOString(),
      projects: projects.map(({ mode: _m, ...r }) => ({ ...r, revision: r.revision ?? 0 })),
      versions,
    };
  });
}

export interface RestoreResult {
  added: number;
  copied: number;
  skipped: number;
  versions: number;
}
/** 백업을 이 브라우저에 합친다. 있는 작품은 덮어쓰지 않는다 (planRestore). 한 트랜잭션: 실패하면 아무것도 바뀌지 않는다. */
export async function restoreBackup(b: Backup): Promise<RestoreResult> {
  // 내용이 프로젝트 파일로 읽히는지 먼저 모두 확인한다.
  const parsed = new Map(b.projects.map((e) => [e.id, parseProject(e.json).project]));
  for (const v of b.versions) parseProject(v.json);
  return tx([PROJECTS, VERSIONS], "readwrite", async (t) => {
    const ps = t.objectStore(PROJECTS);
    const vs = t.objectStore(VERSIONS);
    const existing = ((await req(ps.getAll())) as ProjectRecord[]).map((r) => ({ id: r.id, updatedAt: r.updatedAt, revision: r.revision ?? 0 }));
    const versionIds = new Set(((await req(vs.getAllKeys())) as IDBValidKey[]).map(String));
    const plan = planRestore(b, { projects: existing, versionIds }, randomId);
    const put = async (e: (typeof b.projects)[number], id: string, title: string) => {
      const p = parsed.get(e.id)!;
      const proj = { ...p, id, title };
      await req(ps.put({ id, title, mode: p.mode, updatedAt: e.updatedAt, revision: e.revision, folder: e.folder, tags: e.tags, deletedAt: e.deletedAt, json: serializeProject(proj) } satisfies ProjectRecord));
    };
    for (const e of plan.add) await put(e, e.id, e.title);
    for (const { entry, newId } of plan.copies) await put(entry, newId, `${entry.title} (백업본)`);
    for (const v of plan.versions) {
      const proj = parseProject(v.json).project;
      await req(vs.put({ ...v, json: serializeProject({ ...proj, id: v.projectId }) } satisfies VersionRecord));
    }
    return { added: plan.add.length, copied: plan.copies.length, skipped: plan.skip.length, versions: plan.versions.length };
  });
}
