import type { VersionMeta } from "@composer-ai/io";
import { randomId } from "@composer-ai/score-model";
import { useEffect, useState } from "react";
import { addVersion, deleteVersion, listVersions, loadProject, loadVersion, saveProject } from "../storage";
import type { Store } from "../store";

const KIND_LABEL: Record<VersionMeta["kind"], string> = { manual: "저장 지점", auto: "자동", "before-restore": "되돌리기 직전" };

/**
 * 버전 기록 (M4 작품 관리). 기획서 6.1·7.6.
 * - "지금 버전 저장": 이름을 붙인 저장 지점(최대 100개).
 * - 자동 기록: 작품을 열 때, 편집 중 10분마다(내용이 바뀐 때만), 되돌리기 직전. 최근 20개.
 * - 되돌리기: 지금 상태를 "되돌리기 직전"으로 남긴 뒤 고른 버전을 지금 작품에 덮어쓴다. 그래서 되돌리기도 되돌릴 수 있다.
 *   Undo 기록은 비워진다(작품을 다시 연다).
 */
export function VersionsPanel({ store, onReopen, onOpenCopy }: { store: Store; onReopen: () => void; onOpenCopy: (id: string) => void }) {
  const projectId = store.state.editor.project.id;
  const [rows, setRows] = useState<VersionMeta[] | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = () => listVersions(projectId).then(setRows, (e: Error) => store.error(`버전 기록을 읽을 수 없습니다: ${e.message}`));
  useEffect(() => void refresh(), [projectId]);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      store.error(`버전 기록 작업 실패: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  };

  const saveNow = () =>
    run(async () => {
      await store.saveNow();
      const name = label.trim() || new Date().toLocaleString("ko-KR");
      await addVersion(store.state.editor.project, "manual", name);
      setLabel("");
      store.info(`버전 "${name}"을(를) 저장했습니다.`);
      await refresh();
    });

  const restore = (v: VersionMeta) =>
    run(async () => {
      const when = new Date(v.createdAt).toLocaleString("ko-KR");
      if (!confirm(`${when} 버전으로 되돌릴까요? 지금 상태는 "되돌리기 직전" 버전으로 남습니다. 실행 취소(↶) 기록은 비워집니다.`)) return;
      store.stop();
      await store.saveNow();
      const cur = (await loadProject(projectId)) ?? store.state.editor.project;
      const old = await loadVersion(v.id);
      if (!old) throw new Error("버전을 찾을 수 없습니다.");
      await addVersion(cur, "before-restore", `${when} 버전으로 되돌리기 전`);
      // 작품 ID는 유지하고, 내용 번호는 계속 늘린다 (같은 번호가 되면 다른 기록과 헷갈린다).
      await saveProject({ ...old, id: cur.id, revision: cur.revision + 1, updatedAt: new Date().toISOString() });
      onReopen();
    });

  const openCopy = (v: VersionMeta) =>
    run(async () => {
      const old = await loadVersion(v.id);
      if (!old) throw new Error("버전을 찾을 수 없습니다.");
      const now = new Date().toISOString();
      const id = randomId();
      await saveProject({ ...old, id, title: `${old.title} (${new Date(v.createdAt).toLocaleDateString("ko-KR")} 버전)`, createdAt: now, updatedAt: now, revision: 0 });
      store.stop();
      await store.saveNow();
      onOpenCopy(id);
    });

  const remove = (v: VersionMeta) =>
    run(async () => {
      if (!confirm("이 버전 기록을 지울까요?")) return;
      await deleteVersion(v.id);
      await refresh();
    });

  return (
    <div className="panel versions" aria-label="버전 기록" data-testid="versions">
      <div className="versions-head">
        <input aria-label="버전 이름" placeholder="버전 이름 (예: 1절 완성)" value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} />
        <button disabled={busy} onClick={() => void saveNow()}>지금 버전 저장</button>
        <span className="hint">작품을 열 때와 편집 중 10분마다 자동으로도 남습니다(최근 20개).</span>
      </div>
      {rows === null ? (
        <p>불러오는 중…</p>
      ) : rows.length === 0 ? (
        <p className="hint">버전 기록이 없습니다.</p>
      ) : (
        <ul className="version-list">
          {rows.map((v) => (
            <li key={v.id} data-kind={v.kind}>
              <span className="when">{new Date(v.createdAt).toLocaleString("ko-KR")}</span>
              <span className={`kind ${v.kind}`}>{KIND_LABEL[v.kind]}</span>
              <span className="label">{v.label}</span>
              <span className="rev">#{v.revision}</span>
              <button disabled={busy} onClick={() => void restore(v)}>이 버전으로 되돌리기</button>
              <button disabled={busy} onClick={() => void openCopy(v)}>사본으로 열기</button>
              <button disabled={busy} onClick={() => void remove(v)} aria-label="버전 지우기">지우기</button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
