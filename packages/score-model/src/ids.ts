import type { Id } from "./types.js";

export type IdGenerator = () => Id;

/**
 * 기본 ID 생성기. 충돌 가능성이 무시할 만한 무작위 ID를 만든다.
 * MusicXML·SVG의 id 속성(XML ID)은 문자로 시작해야 하므로 "n"을 앞에 붙인다.
 */
export const randomId: IdGenerator = () => {
  const c = globalThis.crypto;
  const body = c?.randomUUID ? c.randomUUID().replace(/-/g, "").slice(0, 15) : Math.random().toString(36).slice(2, 17).padEnd(15, "0");
  return `n${body}`;
};

/** 테스트용 결정적 ID 생성기: prefix-1, prefix-2, … */
export function sequentialIds(prefix = "id"): IdGenerator {
  let i = 0;
  return () => `${prefix}-${++i}`;
}
