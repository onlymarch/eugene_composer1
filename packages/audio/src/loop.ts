/**
 * 긴 음을 위한 반복 구간 만들기 (M5).
 *
 * 지속음 악기의 녹음은 6초 이하라서 더 긴 음은 중간에 사라진다. 불러온 녹음의 가운데를 반복 구간으로 만든다.
 *  1) 끝 쪽 감쇠를 피해 반복 끝을 정하고, 파형이 가장 비슷한 곳을 반복 시작으로 고른다.
 *  2) 반복 구간의 크기를 고르게 맞춰, 녹음이 서서히 작아진 것이 되풀이마다 출렁이지 않게 한다.
 *  3) 반복 끝 직전을 반복 시작 직전과 겹쳐 섞어 이음새를 없앤다.
 * 채널 데이터를 직접 고친다.
 */

export interface Loop {
  /** 버퍼 안의 시각(초). */
  start: number;
  end: number;
}

/** 녹음 끝의 감쇠(0.5초)와 여유. */
const TAIL = 0.7;
const FADE = 0.4;
const WINDOW = 0.25;

export function makeLoop(channels: Float32Array[], sampleRate: number, onset: number): Loop | null {
  const data = channels[0];
  if (!data) return null;
  const n = (sec: number) => Math.round(sec * sampleRate);
  // 녹음에서 일찍 손을 뗀 음도 있다. 소리가 평소 크기의 절반(-6 dB)보다 작아지기 전에서 끝낸다
  const block = n(0.1);
  const levels: number[] = [];
  for (let at = n(onset); at + block <= data.length; at += block) {
    let sum = 0;
    for (let i = at; i < at + block; i++) sum += data[i]! * data[i]!;
    levels.push(Math.sqrt(sum / block));
  }
  const usual = [...levels].sort((a, b) => a - b)[Math.floor(levels.length / 2)] ?? 0;
  let strong = levels.length - 1;
  while (strong > 0 && levels[strong]! < usual / 2) strong--;
  const end = Math.min(data.length - n(TAIL), n(onset) + strong * block - n(0.1));
  // 소리가 난 뒤 1초쯤(어택이 끝난 곳)부터 반복한다. 짧은 녹음은 조금 앞당긴다
  const target = n(onset) + Math.min(n(1), Math.floor((end - n(onset)) / 3));
  const fade = Math.min(n(FADE), target - n(onset));
  if (end - target < n(0.8) || fade < n(0.1)) return null;

  // 반복 끝 직전과 가장 닮은 곳을 target 부근(±30 ms)에서 찾는다
  const size = Math.min(n(0.05), fade);
  let start = target;
  let best = -Infinity;
  for (let at = target - n(0.03); at <= target + n(0.03); at++) {
    if (at - fade < 0) continue;
    let ab = 0;
    let aa = 0;
    for (let i = 1; i <= size; i += 2) {
      const a = data[at - i]!;
      ab += a * data[end - i]!;
      aa += a * a;
    }
    const score = ab / (Math.sqrt(aa) || 1);
    if (score > best) {
      best = score;
      start = at;
    }
  }

  // 크기 고르기: WINDOW마다 RMS를 재고, 반복 시작의 크기에 맞춰 이득을 직선으로 잇는다
  const rms = (center: number) => {
    const half = n(WINDOW / 2);
    let sum = 0;
    let count = 0;
    for (const c of channels)
      for (let i = Math.max(0, center - half); i < Math.min(c.length, center + half); i++, count++) sum += c[i]! * c[i]!;
    return Math.sqrt(sum / (count || 1));
  };
  const reference = rms(start);
  const step = n(WINDOW);
  const points: { at: number; gain: number }[] = [];
  for (let at = start; at < end + step; at += step) {
    const level = rms(Math.min(at, end - n(WINDOW / 2)));
    points.push({ at: Math.min(at, end), gain: Math.min(4, Math.max(0.25, reference / (level || reference || 1))) });
    if (at >= end) break;
  }
  for (const c of channels)
    for (let k = 0; k + 1 < points.length; k++) {
      const a = points[k]!;
      const b = points[k + 1]!;
      for (let i = a.at; i < b.at; i++) c[i]! *= a.gain + ((b.gain - a.gain) * (i - a.at)) / (b.at - a.at);
    }

  // 이음새: 두 구간이 닮았으면 직선, 아니면 같은 에너지로 섞는다
  let ab = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 1; i <= fade; i++) {
    const a = data[end - i]!;
    const b = data[start - i]!;
    ab += a * b;
    aa += a * a;
    bb += b * b;
  }
  const alike = ab / (Math.sqrt(aa * bb) || 1) > 0.5;
  for (const c of channels)
    for (let i = 0; i < fade; i++) {
      const t = (i + 1) / fade;
      const out = alike ? 1 - t : Math.cos((t * Math.PI) / 2);
      const into = alike ? t : Math.sin((t * Math.PI) / 2);
      c[end - fade + i] = c[end - fade + i]! * out + c[start - fade + i]! * into;
    }
  return { start: start / sampleRate, end: end / sampleRate };
}
