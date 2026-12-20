import { parseProject, type Project, serializeProject } from "@composer-ai/score-model";

/**
 * 브라우저 안 저장소(IndexedDB). 서버로 보내지 않는다.
 * 레코드에는 직렬화된 프로젝트 파일(JSON 문자열)을 그대로 담아
 * "저장 후 다시 열기"가 파일 내보내기·가져오기와 같은 경로(serialize/parse)를 거치게 한다.
 */
export interface ProjectRecord {
  id: string;
  title: string;
  mode: Project["mode"];
  updatedAt: string;
  json: string;
}

const DB = "composer-ai";
const STORE = "projects";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise<T>((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const req = fn(t.objectStore(STORE));
    t.oncomplete = () => {
      db.close();
      resolve(req.result);
    };
    t.onerror = () => {
      db.close();
      reject(t.error);
    };
  });
}

export async function listProjects(): Promise<Omit<ProjectRecord, "json">[]> {
  const all = await tx<ProjectRecord[]>("readonly", (s) => s.getAll());
  return all.map(({ json: _j, ...r }) => r).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export async function saveProject(p: Project): Promise<void> {
  const rec: ProjectRecord = { id: p.id, title: p.title, mode: p.mode, updatedAt: p.updatedAt, json: serializeProject(p) };
  await tx("readwrite", (s) => s.put(rec));
}

export async function loadProjectText(id: string): Promise<string | null> {
  const rec = await tx<ProjectRecord | undefined>("readonly", (s) => s.get(id));
  return rec?.json ?? null;
}

export async function loadProject(id: string): Promise<Project | null> {
  const text = await loadProjectText(id);
  return text ? parseProject(text).project : null;
}

export async function deleteProject(id: string): Promise<void> {
  await tx("readwrite", (s) => s.delete(id));
}
