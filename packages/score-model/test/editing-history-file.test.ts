import { describe, expect, it } from "vitest";
import {
  buildTimeline,
  canRedo,
  canUndo,
  createEditorState,
  createPart,
  dur,
  execute,
  isProposalCurrent,
  parsePitch,
  parseProject,
  ProjectFileError,
  redo,
  serializeProject,
  undo,
  validateProject,
  type ScoreProposal,
} from "../src/index.js";
import { chord, FIXED_NOW, frac, pianoProject, q, rest, run } from "./helpers.js";

const events = (s: ReturnType<typeof createEditorState>, staff = 0) =>
  s.project.parts[0]!.staves[staff]!.voices[0]!.events;

describe("음표 입력·편집 (기획서 3.3)", () => {
  it("음표·쉼표·화음·점음표·임시표 입력", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    let s = createEditorState(project);
    s = run(s, [
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), q(0), "quarter", ["C4", "E4", "G4"]) },
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), q(1), "quarter", ["F#4"], 1) },
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), { n: 5, d: 8 }, "eighth", ["G4"]) },
      { type: "insertEvent", voiceId: rhVoice, event: rest(ids, m(0), q(3), "quarter") },
    ]);
    const ev = events(s);
    expect(ev).toHaveLength(4);
    expect(ev[0]!.kind === "chord" && ev[0]!.notes.length).toBe(3);
    expect(validateProject(s.project)).toEqual([]);
  });

  it("덮어쓰기: 2분음표 위에 4분음표를 넣으면 겹치는 기존 음표가 교체된다", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    let s = createEditorState(project);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), q(0), "half", ["C4"]) }]);
    const quarter = chord(ids, m(0), q(1), "quarter", ["D4"]);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: quarter }]);
    expect(events(s).map((e) => e.id)).toEqual([quarter.id]);
  });

  it("삭제는 같은 ID·같은 길이의 쉼표로 바꾼다 (뒤 음표 위치 보존)", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    let s = createEditorState(project);
    const a = chord(ids, m(0), q(0), "quarter", ["C4"]);
    const b = chord(ids, m(0), q(1), "quarter", ["D4"]);
    s = run(s, [a, b].map((event) => ({ type: "insertEvent" as const, voiceId: rhVoice, event })));
    s = run(s, [{ type: "deleteEvent", eventId: a.id }]);
    expect(events(s)[0]).toMatchObject({ id: a.id, kind: "rest" });
    expect(events(s)[1]).toMatchObject({ id: b.id, position: { offset: q(1) } });
  });

  it("화음의 마지막 음을 빼면 쉼표가 되고, 쉼표에 음을 더하면 음표가 된다", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    let s = createEditorState(project);
    const a = chord(ids, m(0), q(0), "quarter", ["C4"]);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: a }]);
    const noteId = a.kind === "chord" ? a.notes[0]!.id : "";
    s = run(s, [{ type: "removeNoteFromChord", eventId: a.id, noteId }]);
    expect(events(s)[0]!.kind).toBe("rest");
    s = run(s, [{ type: "addNoteToChord", eventId: a.id, note: { id: ids(), pitch: parsePitch("A4") } }]);
    expect(events(s)[0]!.kind).toBe("chord");
  });

  it("마디를 넘는 음표는 거부되고 원본은 그대로다 (Error)", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    const s = createEditorState(project);
    const r = execute(s, [{ type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), q(3), "half", ["C4"]) }], "x", FIXED_NOW);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("measure-overflow");
    expect(r.state).toBe(s);
  });

  it("음역 초과는 Error가 아니라 Warning으로 적용된다 (기획서 4.6)", () => {
    const { project, ids, m } = pianoProject();
    const vln = createPart("violin", m(0), ids);
    let s = createEditorState(project);
    const r = execute(s, [
      { type: "addPart", part: vln },
      { type: "insertEvent", voiceId: vln.staves[0]!.voices[0]!.id, event: chord(ids, m(0), q(0), "quarter", ["C3"]) },
    ], "x", FIXED_NOW);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.issues.map((i) => [i.severity, i.code])).toEqual([["warning", "out-of-range"]]);
  });
});

describe("마디 관리 (기획서 8.3)", () => {
  it("앞에 마디를 추가·삭제해도 기존 음표의 마디·오프셋이 바뀌지 않는다", () => {
    const { project, ids, rhVoice, m } = pianoProject(3);
    let s = createEditorState(project);
    const a = chord(ids, m(2), q(1), "quarter", ["E4"]);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: a }]);
    const newM = { id: ids() };
    s = run(s, [{ type: "insertMeasures", index: 0, measures: [newM] }]);
    expect(buildTimeline(s.project).absolute(events(s)[0]!.position)).toEqual({ n: 13, d: 4 });
    expect(s.project.timeline.timeSignatures[0]!.measureId).toBe(newM.id); // 시작 박자표가 새 첫 마디로 이동
    expect(validateProject(s.project)).toEqual([]);
    s = run(s, [{ type: "deleteMeasures", measureIds: [newM.id, m(0)] }]);
    expect(events(s)[0]).toMatchObject({ id: a.id, position: { measureId: m(2), offset: q(1) } });
    expect(validateProject(s.project)).toEqual([]); // 시작 박자·조표·템포·음자리표가 보존됨
  });

  it("삭제한 마디의 음표는 함께 지워진다", () => {
    const { project, ids, rhVoice, m } = pianoProject(3);
    let s = createEditorState(project);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(1), q(0), "quarter", ["E4"]) }]);
    s = run(s, [{ type: "deleteMeasures", measureIds: [m(1)] }]);
    expect(events(s)).toHaveLength(0);
    expect(s.project.measures).toHaveLength(2);
  });

  it("모든 마디 삭제는 거부된다", () => {
    const { project, m } = pianoProject(2);
    const r = execute(createEditorState(project), [{ type: "deleteMeasures", measureIds: [m(0), m(1)] }], "x");
    expect(r.ok).toBe(false);
  });

  it("박자 변경으로 기존 음표가 넘치면 트랜잭션 전체가 거부된다 (재마디화는 M3)", () => {
    const { project, ids, rhVoice, m } = pianoProject(2);
    let s = createEditorState(project);
    s = run(s, [{ type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(1), q(0), "whole", ["C4"]) }]);
    const r = execute(s, [{ type: "setTimeSignature", id: ids(), measureId: m(1), numerator: 3, denominator: 4 }], "x");
    expect(r.ok).toBe(false);
    expect(r.state.project.timeline.timeSignatures).toHaveLength(1);
  });
});

describe("Undo/Redo (기획서 7.6)", () => {
  it("여러 명령의 트랜잭션은 한 번에 되돌리고 다시 실행된다", () => {
    const { project, ids, rhVoice, lhVoice, m } = pianoProject();
    const s0 = createEditorState(project);
    const s1 = run(s0, [
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), q(0), "quarter", ["E5"]) },
      { type: "insertEvent", voiceId: lhVoice, event: chord(ids, m(0), q(0), "quarter", ["C3"]) },
      { type: "setTitle", title: "Sonatina" },
    ], "AI 제안 적용");
    expect(canUndo(s1)).toBe(true);
    const s2 = undo(s1, FIXED_NOW);
    expect(s2.project.title).toBe("Test");
    expect(events(s2, 0)).toHaveLength(0);
    expect(events(s2, 1)).toHaveLength(0);
    expect(canRedo(s2)).toBe(true);
    const s3 = redo(s2, FIXED_NOW);
    expect({ ...s3.project, revision: 0 }).toEqual({ ...s1.project, revision: 0 });
  });

  it("revision은 편집·Undo·Redo 모두에서 증가한다 (되돌아가지 않음)", () => {
    const { project } = pianoProject();
    let s = createEditorState(project);
    s = run(s, [{ type: "setTitle", title: "A" }]);
    s = undo(s);
    s = redo(s);
    expect(s.project.revision).toBe(3);
  });

  it("새 편집을 하면 Redo 기록이 사라진다", () => {
    const { project } = pianoProject();
    let s = createEditorState(project);
    s = run(s, [{ type: "setTitle", title: "A" }]);
    s = undo(s);
    s = run(s, [{ type: "setTitle", title: "B" }]);
    expect(canRedo(s)).toBe(false);
  });

  it("AI 제안 이후 사용자가 편집하면 오래된 제안으로 판정된다", () => {
    const { project } = pianoProject();
    let s = createEditorState(project);
    const proposal: ScoreProposal = {
      proposalId: "p1",
      baseRevision: s.project.revision,
      scope: { kind: "project" },
      operations: [{ type: "setTitle", title: "AI" }],
      rationale: "",
      validation: [],
      status: "pending",
    };
    expect(isProposalCurrent(proposal, s.project)).toBe(true);
    s = run(s, [{ type: "setComposer", composer: "me" }]);
    expect(isProposalCurrent(proposal, s.project)).toBe(false);
  });
});

describe("저장·불러오기 (기획서 6.1, 8.3)", () => {
  it("저장 후 다시 열면 내용이 완전히 같다 (조바꿈·박자 변경·셋잇단음표·이조 악기 포함)", () => {
    const { project, ids, rhVoice, m } = pianoProject(3);
    const cl = createPart("clarinet-bb", m(0), ids);
    let s = createEditorState(project);
    const tg = ids();
    s = run(s, [
      { type: "addPart", part: cl },
      { type: "setKeySignature", id: ids(), measureId: m(1), fifths: -3, mode: "minor" },
      { type: "setTimeSignature", id: ids(), measureId: m(2), numerator: 6, denominator: 8 },
      ...[0, 1, 2].map((i) => ({
        type: "insertEvent" as const,
        voiceId: rhVoice,
        event: { id: ids(), kind: "chord" as const, tupletGroupId: tg, position: { measureId: m(0), offset: frac(i, 12) }, duration: dur("eighth", 0, { actual: 3, normal: 2 }), notes: [{ id: ids(), pitch: parsePitch("Eb5"), tieToNext: i === 2 }] },
      })),
    ]);
    const { project: loaded, issues } = parseProject(serializeProject(s.project));
    expect(loaded).toEqual(s.project);
    expect(issues).toEqual([]);
  });

  it("기약분수가 아닌 위치는 편집 단계에서 거부된다", () => {
    const { project, ids, rhVoice, m } = pianoProject();
    const r = execute(createEditorState(project), [
      { type: "insertEvent", voiceId: rhVoice, event: chord(ids, m(0), { n: 2, d: 8 }, "quarter", ["C4"]) },
    ], "x");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]!.code).toBe("invalid-fraction");
  });

  it("손상된 파일은 조용히 부분 복원하지 않고 이유와 함께 거부한다", () => {
    expect(() => parseProject("not json")).toThrow(ProjectFileError);
    expect(() => parseProject(JSON.stringify({ format: "other" }))).toThrow(/프로젝트 파일이 아닙니다/);
    expect(() => parseProject(JSON.stringify({ format: "composer-ai-project", schemaVersion: 99, project: {} }))).toThrow(/새로운 버전/);
    const { project } = pianoProject();
    const bad = JSON.parse(serializeProject(project));
    bad.project.timeline.tempos[0].beatUnit = { n: 2, d: 8 }; // 기약분수가 아님
    try {
      parseProject(JSON.stringify(bad));
      expect.unreachable();
    } catch (e) {
      expect((e as ProjectFileError).details.join()).toMatch(/beatUnit/);
    }
  });
});

describe("음표 간격 설정 setLayout (M3 잔여)", () => {
  it("범위 안 값은 저장·왕복되고, 1이면 설정을 지운다. 범위 밖은 거부한다. Undo로 되돌린다", () => {
    const s0 = createEditorState(pianoProject().project);
    const r = execute(s0, [{ type: "setLayout", noteSpacing: 1.3 }], "간격", FIXED_NOW);
    if (!r.ok) throw new Error("fail");
    expect(r.state.project.layout).toEqual({ noteSpacing: 1.3 });
    expect(parseProject(serializeProject(r.state.project)).project.layout).toEqual({ noteSpacing: 1.3 });
    const r1 = execute(r.state, [{ type: "setLayout", noteSpacing: 1 }], "간격", FIXED_NOW);
    if (!r1.ok) throw new Error("fail");
    expect(r1.state.project.layout).toBeUndefined();
    expect(execute(s0, [{ type: "setLayout", noteSpacing: 3 }], "간격", FIXED_NOW).ok).toBe(false);
    expect(undo(r.state).project.layout).toBeUndefined();
  });
});
