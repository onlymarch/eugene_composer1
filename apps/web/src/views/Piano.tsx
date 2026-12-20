import { useState } from "react";

/** 가상 건반 (실음). 누르면 조표에 맞는 철자로 입력된다. Shift+클릭 = 선택한 음표에 화음 음 추가. */
const BLACK = new Set([1, 3, 6, 8, 10]);
const NAMES = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"];

export function Piano({ onKey }: { onKey: (midi: number, chord: boolean) => void }) {
  const [base, setBase] = useState(48); // C3
  const keys = Array.from({ length: 25 }, (_, i) => base + i);
  const whites = keys.filter((m) => !BLACK.has(m % 12));
  return (
    <div className="piano-row">
      <button onClick={() => setBase(Math.max(21, base - 12))} aria-label="건반 한 옥타브 아래">◀</button>
      <div className="piano" role="group" aria-label="가상 건반">
        {whites.map((m) => {
          const black = m + 1;
          const hasBlack = BLACK.has(black % 12) && black <= base + 24;
          return (
            <div key={m} className="wkey-wrap">
              <button className="wkey" data-midi={m} aria-label={`${NAMES[m % 12]}${Math.floor(m / 12) - 1}`} onClick={(e) => onKey(m, e.shiftKey)}>
                {m % 12 === 0 ? `C${Math.floor(m / 12) - 1}` : ""}
              </button>
              {hasBlack && (
                <button className="bkey" data-midi={black} aria-label={`${NAMES[black % 12]}${Math.floor(black / 12) - 1}`} onClick={(e) => onKey(black, e.shiftKey)} />
              )}
            </div>
          );
        })}
      </div>
      <button onClick={() => setBase(Math.min(84, base + 12))} aria-label="건반 한 옥타브 위">▶</button>
    </div>
  );
}
