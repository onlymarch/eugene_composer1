import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { loadProject } from "./storage";
import { openStore, type Store } from "./store";
import "./styles.css";
import { Editor } from "./views/Editor";
import { Home } from "./views/Home";
import { Licenses } from "./views/Licenses";
import { NewProject } from "./views/NewProject";

function useHash() {
  const [hash, setHash] = useState(location.hash || "#/");
  useEffect(() => {
    const on = () => setHash(location.hash || "#/");
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function EditorRoute({ id, go }: { id: string; go: (h: string) => void }) {
  const [store, setStore] = useState<Store | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    loadProject(id)
      .then((p) => {
        if (!alive) return;
        if (!p) setError("작품을 찾을 수 없습니다.");
        else setStore(openStore(p));
      })
      .catch((e: Error) => alive && setError(`작품을 열 수 없습니다: ${e.message}`));
    return () => {
      alive = false;
    };
  }, [id]);
  if (error)
    return (
      <div className="home">
        <div className="banner error" role="alert">{error}</div>
        <button onClick={() => go("#/")}>홈으로</button>
      </div>
    );
  if (!store) return <div className="loading">작품을 여는 중…</div>;
  return <Editor store={store} onHome={() => go("#/")} />;
}

function App() {
  const hash = useHash();
  const go = (h: string) => {
    location.hash = h;
  };
  const edit = /^#\/edit\/(.+)$/.exec(hash);
  if (edit) return <EditorRoute key={edit[1]} id={decodeURIComponent(edit[1]!)} go={go} />;
  if (hash === "#/new") return <NewProject go={go} />;
  if (hash === "#/licenses") return <Licenses go={go} />;
  return <Home go={go} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
