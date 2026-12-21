import { parseProject, ProjectFileError, randomId } from "@composer-ai/score-model";
import { useEffect, useMemo, useState } from "react";
import { download, safeFileName } from "../download";
import { deleteProject, listProjects, loadProject, loadProjectText, type ProjectRecord, saveProject } from "../storage";

type Row = Omit<ProjectRecord, "json">;

export function Home({ go }: { go: (hash: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [error, setError] = useState<string | null>(null);
  const refresh = () => listProjects().then(setRows).catch((e: Error) => setError(`저장소를 열 수 없습니다: ${e.message}`));
  useEffect(() => void refresh(), []);
  const shown = useMemo(() => (rows ?? []).filter((r) => r.title.toLowerCase().includes(q.toLowerCase())), [rows, q]);

  const duplicate = async (id: string) => {
    const p = await loadProject(id);
    if (!p) return;
    const now = new Date().toISOString();
    await saveProject({ ...p, id: randomId(), title: `${p.title} (복사본)`, createdAt: now, updatedAt: now, revision: 0 });
    void refresh();
  };
  const rename = async (id: string, old: string) => {
    const title = prompt("새 제목", old)?.trim();
    if (!title) return;
    const p = await loadProject(id);
    if (!p) return;
    await saveProject({ ...p, title, updatedAt: new Date().toISOString(), revision: p.revision + 1 });
    void refresh();
  };
  const remove = async (id: string, title: string) => {
    if (!confirm(`"${title}"을(를) 삭제할까요? 이 작업은 되돌릴 수 없습니다. 필요하면 먼저 백업하세요.`)) return;
    await deleteProject(id);
    void refresh();
  };
  const backup = async (id: string, title: string) => {
    const text = await loadProjectText(id);
    if (text) download(`${safeFileName(title)}.cai.json`, text, "application/json");
  };
  const importFile = async (file: File) => {
    try {
      const { project, issues } = parseProject(await file.text());
      const exists = rows?.some((r) => r.id === project.id);
      const p = exists ? { ...project, id: randomId() } : project;
      await saveProject(p);
      const errs = issues.filter((i) => i.severity === "error");
      setError(errs.length ? `가져왔지만 확인할 문제가 ${errs.length}개 있습니다.` : null);
      go(`#/edit/${p.id}`);
    } catch (e) {
      setError(e instanceof ProjectFileError ? `열 수 없는 파일입니다: ${e.message}` : `가져오기 실패: ${(e as Error).message}`);
    }
  };

  return (
    <div className="home">
      <header className="home-head">
        <h1>COMPOSER AI</h1>
        <span className="badge">M3 · 사보 (리듬·표현 기호·편성)</span>
      </header>
      <div className="home-actions">
        <button className="primary" onClick={() => go("#/new")}>＋ 새 작품</button>
        <label className="button">
          파일 가져오기
          <input type="file" accept=".json,.cai,application/json" hidden onChange={(e) => e.target.files?.[0] && void importFile(e.target.files[0])} />
        </label>
        <button disabled title="개발 예정">다른 사람 작품 (개발 예정)</button>
        <button disabled title="개발 예정">Studio (개발 예정)</button>
        <button disabled title="개발 예정">AI 작곡 도우미 (개발 예정)</button>
      </div>
      {error && <div className="banner error" role="alert">{error}</div>}
      <input className="search" placeholder="작품 검색" aria-label="작품 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      {rows === null ? (
        <p>불러오는 중…</p>
      ) : shown.length === 0 ? (
        <p className="hint">저장된 작품이 없습니다. 작품은 이 브라우저 안에만 저장됩니다. 중요한 작품은 백업 파일로 내려받으세요.</p>
      ) : (
        <ul className="project-list" data-testid="project-list">
          {shown.map((r) => (
            <li key={r.id}>
              <button className="open" onClick={() => go(`#/edit/${r.id}`)}>
                <strong>{r.title}</strong>
                <span>{r.mode === "classical" ? "클래식" : "현대음악"} · {new Date(r.updatedAt).toLocaleString("ko-KR")}</span>
              </button>
              <div className="row-actions">
                <button onClick={() => void rename(r.id, r.title)}>이름 변경</button>
                <button onClick={() => void duplicate(r.id)}>복제</button>
                <button onClick={() => void backup(r.id, r.title)}>백업</button>
                <button onClick={() => void remove(r.id, r.title)}>삭제</button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <footer className="home-foot">
        <a href="#/licenses">오픈소스 라이선스</a>
      </footer>
    </div>
  );
}
