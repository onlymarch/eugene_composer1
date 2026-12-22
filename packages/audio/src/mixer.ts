/** 파트 하나의 믹서 설정. volume은 0~150 (%). */
export interface PartMix {
  volume: number;
  mute: boolean;
  solo: boolean;
}

export const DEFAULT_MIX: PartMix = { volume: 100, mute: false, solo: false };

/**
 * 파트별 게인. 솔로가 하나라도 있으면 솔로 파트만 들리고, 음소거는 솔로보다 앞선다.
 * 게인은 음량(%)의 제곱에 비례한다 (50% ≈ -12 dB).
 */
export function partGains(partIds: readonly string[], mixer: Readonly<Record<string, PartMix>>): number[] {
  const mixes = partIds.map((id) => mixer[id] ?? DEFAULT_MIX);
  const soloing = mixes.some((m) => m.solo);
  return mixes.map((m) => (m.mute || (soloing && !m.solo) ? 0 : (m.volume / 100) ** 2));
}
