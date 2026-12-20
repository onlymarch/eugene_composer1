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
      <p>COMPOSER AI 웹앱에 포함된 외부 구성요소입니다. 모두 재배포와 상업적 사용이 허용된 라이선스(MIT, BSD, ISC, Zlib 등)입니다. 두 라이선스 중 고를 수 있는 구성요소(JSZip: MIT 또는 GPL-3.0)는 MIT를 선택해 사용합니다.</p>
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
