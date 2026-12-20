import type { Id } from "./types.js";

export type IdGenerator = () => Id;

/** 기본 ID 생성기. 충돌 가능성이 무시할 만한 무작위 ID를 만든다. */
export const randomId: IdGenerator = () => {
  const c = globalThis.crypto;
  if (c?.randomUUID) return c.randomUUID().replace(/-/g, "").slice(0, 16);
  return Math.random().toString(36).slice(2, 18).padEnd(16, "0");
};

/** 테스트용 결정적 ID 생성기: prefix-1, prefix-2, … */
export function sequentialIds(prefix = "id"): IdGenerator {
  let i = 0;
  return () => `${prefix}-${++i}`;
}
