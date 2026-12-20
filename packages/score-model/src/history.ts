import { applyPatches, enablePatches, type Patch, produceWithPatches } from "immer";
import { applyCommand, type Command, CommandError } from "./commands.js";
import type { Project } from "./types.js";
import { errorsOf, type Issue, issueKey, validateProject } from "./validate.js";

enablePatches();

/** Undo 한 단위. 여러 명령(예: AI가 8마디를 바꾼 제안)도 하나의 트랜잭션이다. */
export interface Transaction {
  label: string;
  commands: Command[];
  patches: Patch[];
  inversePatches: Patch[];
}

export interface EditorState {
  project: Project;
  undoStack: Transaction[];
  redoStack: Transaction[];
}

export type ExecuteResult =
  | { ok: true; state: EditorState; issues: Issue[] }
  | { ok: false; state: EditorState; errors: Issue[] };

export const MAX_UNDO = 500;

export function createEditorState(project: Project): EditorState {
  return { project, undoStack: [], redoStack: [] };
}

function bump(p: Project, now: string): Project {
  return { ...p, revision: p.revision + 1, updatedAt: now };
}

/**
 * 명령 목록을 하나의 트랜잭션으로 원자적으로 적용한다.
 *
 *  - 명령 하나라도 실패하거나, 적용 결과에 새 Error가 생기면 전체를 거부하고 원래 상태를 돌려준다.
 *  - 이미 있던 Error(예: 손상된 파일을 연 경우)는 새 Error로 세지 않으므로 수리 편집이 가능하다.
 *  - 성공하면 revision이 1 증가하고 Undo 스택에 쌓이며 Redo 스택은 비워진다.
 */
export function execute(
  state: EditorState,
  commands: Command[],
  label: string,
  now: () => string = () => new Date().toISOString(),
): ExecuteResult {
  if (commands.length === 0) return { ok: true, state, issues: validateProject(state.project) };
  let next: Project;
  let patches: Patch[];
  let inversePatches: Patch[];
  try {
    [next, patches, inversePatches] = produceWithPatches(state.project, (draft) => {
      for (const c of commands) applyCommand(draft, c);
    });
  } catch (e) {
    if (e instanceof CommandError || e instanceof RangeError) {
      return { ok: false, state, errors: [{ severity: "error", code: "command-failed", message: e.message }] };
    }
    throw e;
  }
  const before = new Set(errorsOf(validateProject(state.project)).map(issueKey));
  const issues = validateProject(next);
  const newErrors = errorsOf(issues).filter((i) => !before.has(issueKey(i)));
  if (newErrors.length > 0) return { ok: false, state, errors: newErrors };

  const tx: Transaction = { label, commands, patches, inversePatches };
  const undoStack = [...state.undoStack, tx].slice(-MAX_UNDO);
  return { ok: true, state: { project: bump(next, now()), undoStack, redoStack: [] }, issues };
}

export const canUndo = (s: EditorState) => s.undoStack.length > 0;
export const canRedo = (s: EditorState) => s.redoStack.length > 0;

export function undo(s: EditorState, now: () => string = () => new Date().toISOString()): EditorState {
  const tx = s.undoStack.at(-1);
  if (!tx) return s;
  return {
    project: bump(applyPatches(s.project, tx.inversePatches), now()),
    undoStack: s.undoStack.slice(0, -1),
    redoStack: [...s.redoStack, tx],
  };
}

export function redo(s: EditorState, now: () => string = () => new Date().toISOString()): EditorState {
  const tx = s.redoStack.at(-1);
  if (!tx) return s;
  return {
    project: bump(applyPatches(s.project, tx.patches), now()),
    undoStack: [...s.undoStack, tx],
    redoStack: s.redoStack.slice(0, -1),
  };
}
