/**
 * 정확한 유리수 시간 단위.
 *
 * 모든 음악적 시간(마디 내 위치, 음길이)은 "온음표 = 1"을 기준으로 한 분수로 저장한다.
 * 부동소수점을 쓰지 않으므로 셋잇단음표·다섯잇단음표를 반복해도 누적 오차가 생기지 않는다.
 *
 * Immer·JSON 직렬화와 호환되도록 클래스가 아닌 평범한 객체 { n, d }를 사용한다.
 * 불변식: d > 0, gcd(|n|, d) = 1, n·d는 안전 정수.
 */
export interface Fraction {
  readonly n: number;
  readonly d: number;
}

function gcd(a: number, b: number): number {
  a = Math.abs(a);
  b = Math.abs(b);
  while (b !== 0) {
    const t = a % b;
    a = b;
    b = t;
  }
  return a;
}

function assertSafe(x: number, label: string): void {
  if (!Number.isSafeInteger(x)) {
    throw new RangeError(`Fraction ${label} is not a safe integer: ${x}`);
  }
}

/** 분수를 만들고 기약분수로 정규화한다. */
export function frac(n: number, d = 1): Fraction {
  assertSafe(n, "numerator");
  assertSafe(d, "denominator");
  if (d === 0) throw new RangeError("Fraction denominator must not be 0");
  if (d < 0) {
    n = -n;
    d = -d;
  }
  if (n === 0) return { n: 0, d: 1 };
  const g = gcd(n, d);
  return { n: n / g, d: d / g };
}

export const ZERO: Fraction = { n: 0, d: 1 };

export function add(a: Fraction, b: Fraction): Fraction {
  return frac(a.n * b.d + b.n * a.d, a.d * b.d);
}

export function sub(a: Fraction, b: Fraction): Fraction {
  return frac(a.n * b.d - b.n * a.d, a.d * b.d);
}

export function mul(a: Fraction, b: Fraction): Fraction {
  return frac(a.n * b.n, a.d * b.d);
}

export function div(a: Fraction, b: Fraction): Fraction {
  if (b.n === 0) throw new RangeError("Division by zero fraction");
  return frac(a.n * b.d, a.d * b.n);
}

/** a < b 이면 음수, 같으면 0, a > b 이면 양수. */
export function cmp(a: Fraction, b: Fraction): number {
  return a.n * b.d - b.n * a.d;
}

export const eq = (a: Fraction, b: Fraction) => cmp(a, b) === 0;
export const lt = (a: Fraction, b: Fraction) => cmp(a, b) < 0;
export const le = (a: Fraction, b: Fraction) => cmp(a, b) <= 0;
export const gt = (a: Fraction, b: Fraction) => cmp(a, b) > 0;
export const ge = (a: Fraction, b: Fraction) => cmp(a, b) >= 0;
export const isZero = (a: Fraction) => a.n === 0;

export function sum(values: readonly Fraction[]): Fraction {
  return values.reduce(add, ZERO);
}

/** 출력 단계(재생 시간 계산 등)에서만 사용한다. 저장에는 쓰지 않는다. */
export function toNumber(a: Fraction): number {
  return a.n / a.d;
}

export function toString(a: Fraction): string {
  return a.d === 1 ? `${a.n}` : `${a.n}/${a.d}`;
}

/** 저장된 값이 정규화된 분수인지 검사한다 (파일 로딩 시 사용). */
export function isNormalized(a: { n: unknown; d: unknown }): a is Fraction {
  return (
    typeof a.n === "number" &&
    typeof a.d === "number" &&
    Number.isSafeInteger(a.n) &&
    Number.isSafeInteger(a.d) &&
    a.d > 0 &&
    gcd(a.n, a.d) === (a.n === 0 ? a.d : 1) &&
    (a.n !== 0 || a.d === 1)
  );
}
