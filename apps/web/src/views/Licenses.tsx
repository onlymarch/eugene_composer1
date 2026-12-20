import data from "../third-party.json";

interface Entry {
  name: string;
  version: string;
  license: string;
  homepage?: string;
  note?: string;
}

/** 앱에 포함되어 배포되는 외부 구성요소와 라이선스. scripts/license-check.mjs가 생성한다. */
export function Licenses({ go }: { go: (hash: string) => void }) {
  const entries = (data as { packages: Entry[] }).packages;
  return (
    <div className="licenses">
      <button onClick={() => go("#/")}>← 홈</button>
      <h1>오픈소스 라이선스</h1>
      <p>COMPOSER AI 웹앱에 포함된 외부 구성요소입니다. 모두 재배포와 상업적 사용이 허용된 라이선스입니다.</p>
      <p>
        Verovio는 LGPL-3.0입니다. 앱 코드와 분리된 별도 파일(WASM·JS 모듈)로 불러오며 수정하지 않았습니다. 소스 코드는{" "}
        <a href="https://github.com/rism-digital/verovio" target="_blank" rel="noreferrer">github.com/rism-digital/verovio</a>에서 받을 수 있고, 사용자는 해당 파일을 다른 버전으로 바꿀 수 있습니다.
      </p>
      <table>
        <thead>
          <tr><th>구성요소</th><th>버전</th><th>라이선스</th></tr>
        </thead>
        <tbody>
          {entries.map((e) => (
            <tr key={`${e.name}@${e.version}`}>
              <td>{e.homepage ? <a href={e.homepage} target="_blank" rel="noreferrer">{e.name}</a> : e.name}{e.note ? <div className="hint small">{e.note}</div> : null}</td>
              <td>{e.version}</td>
              <td>{e.license}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        각 구성요소의 라이선스 원문: <a href="./THIRD_PARTY_LICENSES.txt" target="_blank" rel="noreferrer">THIRD_PARTY_LICENSES.txt</a>
      </p>
      <p className="hint">재생 소리는 브라우저에서 직접 합성한 임시 음원이며 외부 음원 파일을 쓰지 않습니다.</p>
    </div>
  );
}
