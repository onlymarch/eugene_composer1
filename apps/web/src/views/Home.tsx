import {
  BackupError,
  type ImportReport,
  importMidi,
  importMusicXML,
  isBackup,
  isMidi,
  isZip,
  matchesQuery,
  MidiImportError,
  MusicXMLImportError,
  MxlError,
  normalizeFolder,
  parseTags,
  parseXml,
  readBackup,
  readMxl,
  TRASH_DAYS,
  writeBackup,
} from "@composer-ai/io";
import { type Project, parseProject, ProjectFileError, randomId } from "@composer-ai/score-model";
import { useEffect, useMemo, useState } from "react";
import { download, safeFileName } from "../download";
import { collectBackup, deleteProject, lastOpened, listProjects, loadProject, loadProjectText, type ProjectRow, restoreBackup, saveProject, updateMeta } from "../storage";

type Row = ProjectRow;
/** 보기: 전체, 폴더 없음, 폴더 하나("f:이름"), 휴지통 */
type View = "all" | "none" | "trash" | `f:${string}`;

export function Home({ go }: { go: (hash: string) => void }) {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [q, setQ] = useState("");
  const [view, setView] = useState<View>("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** MusicXML·MIDI 가져오기 결과: 손실·메모가 있으면 열기 전에 보여 준다. */
  const [pending, setPending] = useState<{ project: Project; report: ImportReport; fileName: string } | null>(null);
  const refresh = () => listProjects().then(setRows).catch((e: Error) => setError(`저장소를 열 수 없습니다: ${e.message}`));
  useEffect(() => void refresh(), []);

  const active = useMemo(() => (rows ?? []).filter((r) => !r.deletedAt), [rows]);
  // 마지막에 연 작품. 기록이 없거나 지워졌으면 가장 최근에 고친 작품 (목록은 고친 순서다).
  const resume = useMemo(() => active.find((r) => r.id === lastOpened()) ?? active[0], [active]);
  const trash = useMemo(() => (rows ?? []).filter((r) => r.deletedAt), [rows]);
  const folders = useMemo(() => [...new Set(active.flatMap((r) => (r.folder ? [r.folder] : [])))].sort((a, b) => a.localeCompare(b, "ko")), [active]);
  const tags = useMemo(() => {
    const c = new Map<string, number>();
    for (const r of active) for (const t of r.tags ?? []) c.set(t, (c.get(t) ?? 0) + 1);
    return [...c].sort((a, b) => a[0].localeCompare(b[0], "ko"));
  }, [active]);
  // 폴더가 사라지면(마지막 작품을 옮김) 전체 보기로 돌아간다.
  const curView: View = view.startsWith("f:") && !folders.includes(view.slice(2)) ? "all" : view;
  const shown = useMemo(() => {
    const base =
      curView === "trash" ? trash : curView === "none" ? active.filter((r) => !r.folder) : curView.startsWith("f:") ? active.filter((r) => r.folder === curView.slice(2)) : active;
    return base.filter((r) => matchesQuery(r, q));
  }, [active, trash, curView, q]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
    } catch (e) {
      setError(`작업 실패: ${(e as Error).message}`);
    }
    void refresh();
  };
  const duplicate = (r: Row) =>
    act(async () => {
      const p = await loadProject(r.id);
      if (!p) return;
      const now = new Date().toISOString();
      await saveProject({ ...p, id: randomId(), title: `${p.title} (복사본)`, createdAt: now, updatedAt: now, revision: 0 }, { folder: r.folder, tags: r.tags });
    });
  const rename = (r: Row) =>
    act(async () => {
      const title = prompt("새 제목", r.title)?.trim();
      if (!title || title === r.title) return;
      const p = await loadProject(r.id);
      if (!p) return;
      await saveProject({ ...p, title, updatedAt: new Date().toISOString(), revision: p.revision + 1 });
    });
  const moveFolder = (r: Row) =>
    act(async () => {
      const hint = folders.length ? `\n있는 폴더: ${folders.join(", ")}` : "";
      const answer = prompt(`폴더 이름 (비우면 폴더에서 뺍니다)${hint}`, r.folder ?? "");
      if (answer === null) return;
      await updateMeta(r.id, { folder: normalizeFolder(answer) });
    });
  const editTags = (r: Row) =>
    act(async () => {
      const answer = prompt("태그 (쉼표로 나눔, 예: 피아노, 숙제)", (r.tags ?? []).join(", "));
      if (answer === null) return;
      await updateMeta(r.id, { tags: parseTags(answer) });
    });
  const toTrash = (r: Row) =>
    act(async () => {
      await updateMeta(r.id, { deletedAt: new Date().toISOString() });
      setNotice(`"${r.title}"을(를) 휴지통으로 옮겼습니다. ${TRASH_DAYS}일 안에 되살릴 수 있습니다.`);
    });
  const untrash = (r: Row) => act(() => updateMeta(r.id, { deletedAt: undefined }));
  const removeForever = (r: Row) =>
    act(async () => {
      if (!confirm(`"${r.title}"을(를) 완전히 지울까요? 버전 기록도 함께 지워지며 되돌릴 수 없습니다.`)) return;
      await deleteProject(r.id);
    });
  const backupOne = (r: Row) =>
    act(async () => {
      const text = await loadProjectText(r.id);
      if (text) download(`${safeFileName(r.title)}.cai.json`, text, "application/json");
    });
  const backupAll = () =>
    act(async () => {
      const b = await collectBackup();
      const day = b.createdAt.slice(0, 10);
      download(`composer-ai-backup-${day}.zip`, writeBackup(b), "application/zip");
      setNotice(`전체 백업 파일을 만들었습니다: 작품 ${b.projects.length}개(휴지통 포함), 버전 기록 ${b.versions.length}개.`);
    });

  const openImported = async (project: Project) => {
    await saveProject(project);
    setPending(null);
    go(`#/edit/${project.id}`);
  };
  const importFile = async (file: File) => {
    setError(null);
    setNotice(null);
    const lower = file.name.toLowerCase();
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (isZip(bytes) && isBackup(bytes)) {
      try {
        const b = readBackup(bytes);
        const when = b.createdAt ? new Date(b.createdAt).toLocaleString("ko-KR") : "날짜 모름";
        if (!confirm(`백업(${when}): 작품 ${b.projects.length}개, 버전 기록 ${b.versions.length}개를 이 브라우저에 합칠까요? 지금 있는 작품은 덮어쓰지 않습니다.`)) return;
        const r = await restoreBackup(b);
        setNotice(`백업을 복원했습니다: 새로 추가 ${r.added}개, 내용이 달라 사본으로 추가 ${r.copied}개, 이미 있어 건너뜀 ${r.skipped}개, 버전 기록 ${r.versions}개.`);
        setView("all");
      } catch (e) {
        setError(e instanceof BackupError ? `백업 파일을 읽을 수 없습니다: ${e.message}` : `백업 복원 실패: ${(e as Error).message}. 아무것도 바뀌지 않았습니다.`);
      }
      void refresh();
      return;
    }
    if (/\.(mid|midi)$/.test(lower) || isMidi(bytes)) {
      try {
        if (!isMidi(bytes)) throw new MidiImportError("MIDI 파일 머리(MThd)가 없습니다.");
        const { project, report } = importMidi(bytes);
        if (project.title === "Imported MIDI") project.title = file.name.replace(/\.(mid|midi)$/i, "");
        // MIDI는 박 정렬·성부 합치기를 거치므로 늘 보고서를 먼저 보여 준다.
        setPending({ project, report, fileName: file.name });
      } catch (e) {
        setError(e instanceof MidiImportError ? e.message : `가져오기 실패: ${(e as Error).message}`);
      }
      return;
    }
    if (/\.(musicxml|xml|mxl)$/.test(lower) || isZip(bytes)) {
      try {
        const xml = isZip(bytes) ? readMxl(bytes) : new TextDecoder().decode(bytes);
        const { project, report } = importMusicXML(parseXml(xml));
        if (project.title === "Untitled") project.title = file.name.replace(/\.(musicxml|xml|mxl)$/i, "");
        if (report.lost.length || report.notes.length || report.issues.some((i) => i.severity === "error")) setPending({ project, report, fileName: file.name });
        else await openImported(project);
      } catch (e) {
        setError(e instanceof MusicXMLImportError || e instanceof MxlError ? `MusicXML을 읽을 수 없습니다: ${e.message}` : `가져오기 실패: ${(e as Error).message}`);
      }
      return;
    }
    try {
      const { project, issues } = parseProject(new TextDecoder().decode(bytes));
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
        <span className="badge">M4 · 파일 호환·작품 관리</span>
      </header>
      {resume && (
        <button className="primary resume" aria-label="이어서 작업하기" aria-describedby="resume-title" onClick={() => go(`#/edit/${encodeURIComponent(resume.id)}`)}>
          이어서 작업하기
          <span className="resume-title" id="resume-title">{resume.title}</span>
        </button>
      )}
      <div className="home-actions">
        <button className="primary" onClick={() => go("#/new")}>＋ 새 작품</button>
        <label className="button">
          파일 가져오기
          <input
            type="file"
            aria-label="파일 가져오기"
            accept=".json,.cai,.musicxml,.xml,.mxl,.mid,.midi,.zip,audio/midi,application/json,application/zip,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void importFile(f);
            }}
          />
        </label>
        <button onClick={() => void backupAll()} disabled={!rows?.length} title="모든 작품·폴더·태그·버전 기록을 zip 하나로 내려받습니다">전체 백업</button>
        <button disabled title="개발 예정">다른 사람 작품 (개발 예정)</button>
        <button disabled title="개발 예정">Studio (개발 예정)</button>
        <button disabled title="개발 예정">AI 작곡 도우미 (개발 예정)</button>
      </div>
      {error && <div className="banner error" role="alert">{error}</div>}
      {notice && <div className="banner info" role="status" data-testid="home-notice">{notice}</div>}
      {pending && <ImportReportView {...pending} onOpen={() => void openImported(pending.project)} onCancel={() => setPending(null)} />}
      <div className="library-bar">
        <select aria-label="보기" value={curView} onChange={(e) => setView(e.target.value as View)}>
          <option value="all">전체 작품 ({active.length})</option>
          {folders.map((f) => (
            <option key={f} value={`f:${f}`}>📁 {f} ({active.filter((r) => r.folder === f).length})</option>
          ))}
          <option value="none">폴더 없음 ({active.filter((r) => !r.folder).length})</option>
          <option value="trash">휴지통 ({trash.length})</option>
        </select>
        <input className="search" placeholder="작품 검색 (제목·폴더·태그, #태그)" aria-label="작품 검색" value={q} onChange={(e) => setQ(e.target.value)} />
      </div>
      {tags.length > 0 && curView !== "trash" && (
        <div className="tag-bar" aria-label="태그">
          {tags.map(([t, n]) => (
            <button key={t} className={`tag ${q.split(/\s+/).includes(`#${t.toLowerCase()}`) ? "on" : ""}`} onClick={() => setQ(q === `#${t.toLowerCase()}` ? "" : `#${t.toLowerCase()}`)}>
              #{t} <small>{n}</small>
            </button>
          ))}
        </div>
      )}
      {curView === "trash" && <p className="hint">휴지통의 작품은 {TRASH_DAYS}일이 지나면 완전히 지워집니다.</p>}
      {rows === null ? (
        <p>불러오는 중…</p>
      ) : shown.length === 0 ? (
        <p className="hint">
          {curView === "trash" ? "휴지통이 비어 있습니다." : q ? "찾는 작품이 없습니다." : "저장된 작품이 없습니다. 작품은 이 브라우저 안에만 저장됩니다. 중요한 작품은 '전체 백업'으로 내려받으세요."}
        </p>
      ) : (
        <ul className="project-list" data-testid="project-list">
          {shown.map((r) => (
            <li key={r.id} data-title={r.title}>
              {r.deletedAt ? (
                <div className="open trashed">
                  <strong>{r.title}</strong>
                  <span>휴지통에 넣은 때 {new Date(r.deletedAt).toLocaleString("ko-KR")}</span>
                </div>
              ) : (
                <button className="open" onClick={() => go(`#/edit/${r.id}`)}>
                  <strong>{r.title}</strong>
                  <span>
                    {r.folder ? `📁 ${r.folder} · ` : ""}
                    {r.mode === "classical" ? "클래식" : "현대음악"} · {new Date(r.updatedAt).toLocaleString("ko-KR")}
                  </span>
                  {r.tags?.length ? <span className="row-tags">{r.tags.map((t) => `#${t}`).join(" ")}</span> : null}
                </button>
              )}
              <div className="row-actions">
                {r.deletedAt ? (
                  <>
                    <button onClick={() => void untrash(r)}>되살리기</button>
                    <button onClick={() => void removeForever(r)}>완전 삭제</button>
                  </>
                ) : (
                  <>
                    <button onClick={() => void rename(r)}>이름 변경</button>
                    <button onClick={() => void moveFolder(r)}>폴더</button>
                    <button onClick={() => void editTags(r)}>태그</button>
                    <button onClick={() => void duplicate(r)}>복제</button>
                    <button onClick={() => void backupOne(r)}>백업</button>
                    <button onClick={() => void toTrash(r)}>삭제</button>
                  </>
                )}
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

/** MusicXML 가져오기 손실 보고서: 버린 요소·바꾼 내용·검증 결과. */
function ImportReportView({ fileName, report, onOpen, onCancel }: { fileName: string; report: ImportReport; onOpen: () => void; onCancel: () => void }) {
  const errors = report.issues.filter((i) => i.severity === "error");
  return (
    <section className="import-report" aria-label="가져오기 보고서" data-testid="import-report">
      <h2>가져오기 보고서 · {fileName}</h2>
      {report.lost.length > 0 && (
        <>
          <p>이 앱이 아직 표현하지 못해 버린 요소입니다. 원본 파일은 바뀌지 않습니다.</p>
          <table>
            <thead>
              <tr><th>요소</th><th>개수</th><th>마디</th></tr>
            </thead>
            <tbody>
              {report.lost.map((l) => (
                <tr key={l.element}><td><code>{l.element}</code></td><td>{l.count}</td><td>{l.measures.length ? l.measures.join(", ") + (l.measures.length >= 10 ? " …" : "") : "—"}</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {report.notes.length > 0 && (
        <ul>{report.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
      )}
      {errors.length > 0 && <p className="error">악보 검사에서 문제 {errors.length}개가 나왔습니다. 열어서 확인하세요. (예: {errors[0]!.message})</p>}
      <div className="row-actions">
        <button className="primary" onClick={onOpen}>작품으로 저장하고 열기</button>
        <button onClick={onCancel}>취소</button>
      </div>
    </section>
  );
}
