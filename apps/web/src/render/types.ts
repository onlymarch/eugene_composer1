import type { Id } from "@composer-ai/score-model";

/** 렌더러와 무관한 악보 배치 정보. 편집기 화면과 자동 시험이 이것만 사용한다. */
export interface StaffBox {
  left: number;
  right: number;
  /** 맨 윗줄·맨 아랫줄의 화면 y 좌표 (clientY 기준). 한 줄 오선은 그 줄을 맨 아랫줄로 두는 5줄 높이로 준다. */
  top: number;
  bottom: number;
  /** 실제로 그린 줄 수 (한 줄 오선 = 1). */
  lines: number;
  /** 줄 간격(px). */
  gap: number;
}

export type HitTarget =
  | { kind: "note"; noteId: Id; eventId: Id }
  | { kind: "rest"; eventId: Id }
  | { kind: "mrest" }
  | { kind: "empty"; eventId: Id | null };

export interface Hit {
  measureIndex: number;
  /** 전체 오선 순서(파트 순서 × 파트 안 오선 순서). */
  staffIndex: number;
  /** 누른 높이의 오선 위치: 맨 아랫줄 = 0, 칸·줄마다 1. */
  staffPos: number;
  target: HitTarget;
}

export interface ScoreLayout {
  /** 표시 강조용 요소: 음표 ID·쉼표 ID·온마디 쉼표 ID·이벤트 ID. */
  elements(id: Id): Element[];
  noteHead(noteId: Id): Element | null;
  hit(clientX: number, clientY: number): Hit | null;
  staffBox(measureIndex: number, staffIndex: number): StaffBox | null;
  /** 음표머리 중심의 오선 위치 (시험용). */
  staffPositionOf(noteId: Id): number | null;
  measureCount(): number;
  staffCount(): number;
  mappedIds(): Id[];
  /** 마디 첫머리에 조표·박자표를 그렸는지 (오선별). */
  signatures(measureIndex: number): { key: boolean; time: boolean }[];
  /** 마디·오선별로 그린 잇단음표 묶음 수 (시험용). */
  tupletCount(measureIndex: number, staffIndex: number): number;
  container: HTMLElement;
}
