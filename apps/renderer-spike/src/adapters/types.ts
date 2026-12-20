import type { Id, Project } from "@composer-ai/score-model";

export interface RenderInfo {
  pages: number;
  systems?: number;
}

/** 렌더러 후보 공통 인터페이스. 편집기는 렌더러를 이 인터페이스 뒤에 두어 교체 가능하게 한다. */
export interface Adapter {
  name: string;
  init(): Promise<void>;
  render(project: Project, container: HTMLElement): Promise<RenderInfo>;
  /** 음표 ID → 화면 요소 (없으면 null). */
  locate(noteId: Id): Element | null;
  /** 화면 요소(클릭 지점) → 음표 ID. */
  identify(el: Element): Id | null;
  /** note: 화음 안 개별 음 단위, event: 화음(이벤트) 단위. */
  granularity: "note" | "event";
}
