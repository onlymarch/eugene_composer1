/** 16비트 PCM WAV 파일을 만든다. 채널은 길이가 같아야 하고, 값이 -1~1을 넘으면 잘린다. */
export function encodeWav(channels: readonly Float32Array[], sampleRate: number): Uint8Array {
  const frames = channels[0]?.length ?? 0;
  const block = channels.length * 2;
  const out = new Uint8Array(44 + frames * block);
  const view = new DataView(out.buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  view.setUint32(4, out.length - 8, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * block, true);
  view.setUint16(32, block, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, frames * block, true);
  let at = 44;
  for (let i = 0; i < frames; i++)
    for (const c of channels) {
      view.setInt16(at, Math.round(Math.max(-1, Math.min(1, c[i]!)) * 32767), true);
      at += 2;
    }
  return out;
}
