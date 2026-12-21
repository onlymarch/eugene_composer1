// 악보 SVG 겹침 측정 (M3 통과 조건: 음표머리·임시표·셈여림 문자 사각형이 서로 겹치지 않는다).
// 브라우저 안에서 실행한다: page.addScriptTag({ path }) 뒤 window.__findCollisions(root).
// OSMD(VexFlow) SVG의 클래스에 기대는 측정이다:
//   음표머리 path.vf-notehead, 셈여림 g.osmd-dynamic, 글자 g.osmd-words,
//   임시표 = g.vf-modifiers 안의 그림 중 같은 음표의 음표머리보다 왼쪽에 있는 것 (OSMD가 임시표에 클래스를 붙이지 않아 위치로 판정한다).
(function () {
  const MIN = 0.75; // 겹친 폭·높이가 둘 다 이 값(px)보다 커야 겹침으로 센다 (글리프 테두리 맞닿음 제외)
  function boxes(root) {
    const out = [];
    const rect = (el) => el.getBoundingClientRect();
    const add = (kind, el, owner) => {
      const r = rect(el);
      if (r.width > 0 && r.height > 0) out.push({ kind, el, owner, l: r.left, r: r.right, t: r.top, b: r.bottom });
    };
    root.querySelectorAll("g.vf-stavenote").forEach((sn, i) => {
      const heads = [...sn.querySelectorAll("path.vf-notehead")];
      heads.forEach((h) => add("notehead", h, i));
      if (!heads.length) return;
      const hr = heads.map(rect);
      const left = Math.min(...hr.map((r) => r.left));
      const hw = Math.max(...hr.map((r) => r.width));
      const hh = Math.max(...hr.map((r) => r.height));
      sn.querySelectorAll("g.vf-modifiers > *").forEach((m) => {
        const r = rect(m);
        // 음표머리 왼쪽 + 임시표 크기(음표머리 대비 폭 1.3배·높이 3.3배 이하). 마디 중간 음자리표 같은 큰 그림은 제외된다.
        if (r.right <= left + 1 && r.width > 0 && r.width <= hw * 1.3 && r.height <= hh * 3.3) add("accidental", m, i);
      });
    });
    root.querySelectorAll("g.osmd-dynamic").forEach((g, i) => add("dynamic", g, `d${i}`));
    root.querySelectorAll("g.osmd-words").forEach((g, i) => add("words", g, `w${i}`));
    return out;
  }
  const CHECK = {
    notehead: ["notehead", "accidental", "dynamic", "words"],
    accidental: ["accidental", "dynamic", "words"],
    dynamic: ["dynamic", "words"],
    words: ["words"],
  };
  window.__findCollisions = function (root) {
    const bs = boxes(root);
    const counts = {};
    bs.forEach((b) => (counts[b.kind] = (counts[b.kind] || 0) + 1));
    const overlaps = [];
    for (let i = 0; i < bs.length; i++)
      for (let j = i + 1; j < bs.length; j++) {
        const a = bs[i], c = bs[j];
        if (!(CHECK[a.kind] || []).includes(c.kind) && !(CHECK[c.kind] || []).includes(a.kind)) continue;
        const w = Math.min(a.r, c.r) - Math.max(a.l, c.l);
        const h = Math.min(a.b, c.b) - Math.max(a.t, c.t);
        if (w <= MIN || h <= MIN) continue;
        // 같은 음표 안의 음표머리끼리(화음 2도 등)와, 두 성부가 같은 자리에 같은 음표머리를 그린 경우(완전히 같은 사각형)는 제외
        if (a.kind === "notehead" && c.kind === "notehead" && (a.owner === c.owner || (Math.abs(a.l - c.l) < 0.5 && Math.abs(a.t - c.t) < 0.5))) continue;
        if (a.kind === "accidental" && c.kind === "accidental" && a.owner === c.owner && a.el === c.el) continue;
        overlaps.push({ a: a.kind, b: c.kind, w: +w.toFixed(1), h: +h.toFixed(1), x: Math.round(Math.max(a.l, c.l)), y: Math.round(Math.max(a.t, c.t)) });
      }
    return { counts, overlaps };
  };
})();
