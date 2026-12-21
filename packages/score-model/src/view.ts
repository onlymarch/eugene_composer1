import { produce } from "immer";
import { isOctaveTransposition } from "./instruments.js";
import { transposePitch } from "./pitch.js";
import type { Project } from "./types.js";

/**
 * 실음 보기 (M3-c). 이조 악기(B♭ 클라리넷·F 호른 등)의 음을 실음으로 바꾼 "보기용 사본"을 만든다.
 * 저장된 프로젝트는 바꾸지 않는다. 음표·이벤트 ID는 그대로라 화면 매핑이 유지된다.
 * 옥타브만 다른 이조(피콜로·기타·콘트라베이스)는 관례대로 기보 옥타브를 유지한다.
 */
export function concertPitchView(p: Project): Project {
  if (!p.parts.some((part) => isConcertChanging(part.instrument.transposition))) return p;
  return produce(p, (d) => {
    for (const part of d.parts) {
      const iv = part.instrument.transposition;
      if (!isConcertChanging(iv)) continue;
      for (const st of part.staves)
        for (const v of st.voices)
          for (const e of v.events) if (e.kind === "chord") for (const n of e.notes) n.pitch = transposePitch(n.pitch, iv);
      part.instrument.transposition = { diatonic: 0, chromatic: 0 };
    }
  });
}

const isConcertChanging = (iv: { diatonic: number; chromatic: number }) =>
  (iv.diatonic !== 0 || iv.chromatic !== 0) && !isOctaveTransposition(iv);

/** 실음 보기에서 이 파트의 음높이를 바꿔 보여주는가 (음 입력을 막을지 판단할 때 쓴다). */
export const showsConcertDifferently = (iv: { diatonic: number; chromatic: number }) => isConcertChanging(iv);
