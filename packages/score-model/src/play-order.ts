import type { MeasureStructure } from "./marks.js";

/**
 * 도돌이표·번호 괄호·D.C./D.S./Fine/Coda를 펼친 재생 순서 (M5). 값은 마디 번호(0부터)의 나열이다.
 *
 * 규칙
 *  - 도돌이는 2번 연주한다. 번호 괄호가 있으면 가장 큰 번호 + 1번(1번 괄호 → 2번)까지 돌고, 차례가 아닌 괄호는 건너뛴다.
 *  - D.C.·D.S.는 한 번만 따른다. 돌아간 뒤에는 도돌이를 다시 하지 않고 마지막 번호 괄호를 연주한다.
 *  - 돌아간 뒤 Fine을 만나면 그 마디에서 끝낸다.
 *  - "al Coda"로 돌아간 뒤에는 To Coda 마디 끝에서 Coda 마디로 간다.
 *    To Coda가 없고 Coda 표지가 둘 이상이면 첫 Coda 자리에서 마지막 Coda로 간다.
 *  - D.S.인데 Segno가 없으면 처음으로 간다. 갈 곳(Coda)이 없으면 지시를 무시한다.
 */
export function playOrder(measures: readonly MeasureStructure[]): number[] {
  const n = measures.length;
  const order: number[] = [];
  const segno = Math.max(0, measures.findIndex((m) => m.segno));
  const codas = measures.flatMap((m, i) => (m.coda ? [i] : []));
  const toCodaMarked = measures.some((m) => m.jump === "to-coda");
  /** 이어진 번호 괄호 묶음에서 가장 큰 번호. */
  const lastEnding = (i: number) => {
    let a = i;
    while (a > 0 && measures[a - 1]!.ending) a--;
    let max = 0;
    for (let k = a; k < n && measures[k]!.ending; k++) max = Math.max(max, ...measures[k]!.ending!);
    return max;
  };

  let i = 0;
  let repeatFrom = 0;
  let pass = 1;
  let jumped: "plain" | "al-fine" | "al-coda" | null = null;
  // 잘못 만든 표시가 있어도 끝나도록 상한을 둔다
  for (let guard = 0; i < n && guard < n * 20 + 20; guard++) {
    const m = measures[i]!;
    if (jumped === "al-coda" && !toCodaMarked && codas.length > 1 && i === codas[0]) {
      i = codas.at(-1)!;
      jumped = "plain";
      continue;
    }
    if (m.repeatStart && i !== repeatFrom) {
      repeatFrom = i;
      pass = 1;
    }
    if (m.ending && !m.ending.includes(jumped ? lastEnding(i) : pass)) {
      i++;
      continue;
    }
    order.push(i);

    if (jumped && m.jump === "fine") break;
    if (jumped === "al-coda" && m.jump === "to-coda" && codas.length) {
      i = codas.at(-1)!;
      jumped = "plain";
      continue;
    }
    if (!jumped) {
      if (m.repeatEnd) {
        const times = m.ending ? Math.max(...m.ending) + 1 : 2;
        if (pass < times) {
          pass++;
          i = repeatFrom;
          continue;
        }
        pass = 1;
        repeatFrom = i + 1;
      } else if (m.ending && !measures[i + 1]?.ending) {
        pass = 1;
        repeatFrom = i + 1;
      }
      const jump = m.jump;
      if (jump && (jump.startsWith("dc") || jump.startsWith("ds"))) {
        jumped = jump.endsWith("al-coda") ? "al-coda" : jump.endsWith("al-fine") ? "al-fine" : "plain";
        i = jump.startsWith("dc") ? 0 : segno;
        continue;
      }
    }
    i++;
  }
  return order;
}
