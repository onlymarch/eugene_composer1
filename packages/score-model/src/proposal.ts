import type { Command } from "./commands.js";
import type { Id, Project } from "./types.js";
import type { Issue } from "./validate.js";

/**
 * AI 제안 (기획서 4.7). 생성은 M6 범위지만, 형식은 M1에서 고정해
 * AI의 operations가 사람의 편집과 같은 Command를 쓰도록 한다.
 */
export interface ScoreProposal {
  proposalId: Id;
  /** AI가 분석한 시점의 project.revision. */
  baseRevision: number;
  scope:
    | { kind: "project" }
    | { kind: "part"; partId: Id }
    | { kind: "measures"; fromMeasureId: Id; toMeasureId: Id; partIds?: Id[] }
    | { kind: "events"; eventIds: Id[] };
  operations: Command[];
  rationale: string;
  validation: Issue[];
  status: "pending" | "accepted" | "rejected" | "stale";
}

/**
 * 제안을 적용해도 되는지 판단한다.
 * 제안 이후 사용자가 편집했다면(revision 변경) 오래된 제안으로 본다.
 * 오래된 제안은 자동 적용하지 않고 AI에게 최신 상태로 다시 분석을 요청한다 (기획서 4.4·부록 A).
 */
export function isProposalCurrent(proposal: ScoreProposal, project: Project): boolean {
  return proposal.baseRevision === project.revision;
}
