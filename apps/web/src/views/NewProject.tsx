import { createPart, createProject, INSTRUMENTS, type ProjectMode, type SkillLevel } from "@composer-ai/score-model";
import { useState } from "react";
import { saveProject } from "../storage";

const KEY_CHOICES = [
  [-4, "A♭ 장조"], [-3, "E♭ 장조"], [-2, "B♭ 장조"], [-1, "F 장조"], [0, "C 장조"], [1, "G 장조"], [2, "D 장조"], [3, "A 장조"], [4, "E 장조"],
] as const;

export function NewProject({ go }: { go: (hash: string) => void }) {
  const [title, setTitle] = useState("새 작품");
  const [composer, setComposer] = useState("");
  const [mode, setMode] = useState<ProjectMode>("classical");
  const [skill, setSkill] = useState<SkillLevel>("intermediate");
  const [instruments, setInstruments] = useState<string[]>(["piano"]);
  const [fifths, setFifths] = useState(0);
  const [time, setTime] = useState("4/4");
  const [bpm, setBpm] = useState(100);
  const [measures, setMeasures] = useState(8);
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    const [n, d] = time.split("/").map(Number);
    const p = createProject({ title: title.trim() || "새 작품", composer, mode, skillLevel: skill, measures, time: { numerator: n!, denominator: d! }, keyFifths: fifths, bpm });
    const first = p.measures[0]!.id;
    const project = { ...p, parts: instruments.map((id) => createPart(id, first)) };
    await saveProject(project);
    go(`#/edit/${project.id}`);
  };

  const toggle = (id: string) => setInstruments((xs) => (xs.includes(id) ? xs.filter((x) => x !== id) : [...xs, id]));

  return (
    <div className="new-project">
      <h1>새 작품</h1>
      <label>제목 <input aria-label="제목" value={title} onChange={(e) => setTitle(e.target.value)} /></label>
      <label>작곡가 <input aria-label="작곡가" value={composer} onChange={(e) => setComposer(e.target.value)} /></label>
      <fieldset>
        <legend>작곡 모드</legend>
        <label><input type="radio" checked={mode === "classical"} onChange={() => setMode("classical")} /> 클래식</label>
        <label><input type="radio" checked={mode === "contemporary"} onChange={() => setMode("contemporary")} /> 현대음악</label>
        <span className="hint">모드에 따른 AI 규칙은 M6에서 적용됩니다.</span>
      </fieldset>
      <fieldset>
        <legend>실력 수준</legend>
        {(["beginner", "intermediate", "advanced"] as const).map((k) => (
          <label key={k}><input type="radio" checked={skill === k} onChange={() => setSkill(k)} /> {{ beginner: "초급", intermediate: "중급", advanced: "고급" }[k]}</label>
        ))}
      </fieldset>
      <fieldset>
        <legend>악기 (없이 시작해도 됩니다)</legend>
        {Object.values(INSTRUMENTS).map((i) => (
          <label key={i.id}><input type="checkbox" checked={instruments.includes(i.id)} onChange={() => toggle(i.id)} /> {i.name}</label>
        ))}
      </fieldset>
      <div className="grid">
        <label>조표 <select value={fifths} onChange={(e) => setFifths(Number(e.target.value))}>{KEY_CHOICES.map(([f, l]) => <option key={f} value={f}>{l}</option>)}</select></label>
        <label>박자 <select value={time} onChange={(e) => setTime(e.target.value)}>{["2/4", "3/4", "4/4", "6/8", "2/2"].map((t) => <option key={t}>{t}</option>)}</select></label>
        <label>빠르기 ♩= <input type="number" min={20} max={300} value={bpm} onChange={(e) => setBpm(Number(e.target.value))} /></label>
        <label>마디 수 <input type="number" min={1} max={500} value={measures} onChange={(e) => setMeasures(Math.max(1, Math.min(500, Number(e.target.value) || 1)))} /></label>
      </div>
      <div className="actions">
        <button onClick={() => go("#/")}>취소</button>
        <button className="primary" disabled={busy || bpm < 20 || bpm > 300} onClick={() => void create()}>만들기</button>
      </div>
    </div>
  );
}
