/**
 * Exact USD accounting in whole microdollars.
 *
 * A USD amount the plugin accepts, stores or compares is converted from its decimal number form to a whole
 * microdollar integer without binary floating-point rounding. A rate that cannot be represented as whole microdollars
 * is refused rather than rounded into a different price claim. Zero is returned only for an explicit zero, never as a
 * placeholder for an unknown price.
 */

const DECIMAL = /^(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/

/** A non-negative finite number as whole USD microdollars, or undefined when it is not exact or not safe. */
export function usdMicros(value: number): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return undefined
  if (value === 0) return 0
  const match = DECIMAL.exec(String(value))
  if (match === null) return undefined
  const whole = match[1]!
  const fraction = match[2] ?? ""
  const exponent = match[3] === undefined ? 0 : Number(match[3])
  if (!Number.isSafeInteger(exponent)) return undefined
  const digits = BigInt(`${whole}${fraction}`)
  const scale = exponent - fraction.length + 6
  let micros: bigint
  if (scale >= 0) {
    if (scale > 400) return undefined
    micros = digits * 10n ** BigInt(scale)
  } else {
    if (-scale > 400) return undefined
    const divisor = 10n ** BigInt(-scale)
    if (digits % divisor !== 0n) return undefined
    micros = digits / divisor
  }
  if (micros > BigInt(Number.MAX_SAFE_INTEGER)) return undefined
  return Number(micros)
}

/** A positive USD rate as whole microdollars; zero and non-exact values are undefined. */
export function positiveUsdMicros(value: number): number | undefined {
  const micros = usdMicros(value)
  return micros !== undefined && micros > 0 ? micros : undefined
}

/** Microdollars as the display USD number; the stored exact value stays an integer microamount. */
export const microsToUsd = (micros: number): number => micros / 1_000_000

/** A whole-microdollar amount times a non-negative integer count, or undefined when it leaves the safe range. */
export function multiplyMicros(micros: number, count: number): number | undefined {
  if (!Number.isSafeInteger(micros) || micros < 0 || !Number.isSafeInteger(count) || count < 0) return undefined
  const total = BigInt(micros) * BigInt(count)
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return undefined
  return Number(total)
}

/** An upper-bound USD amount for a duration at an hourly rate, rounded up to a whole microdollar. */
export function durationMicros(usdPerHourMicros: number, seconds: number): number | undefined {
  if (!Number.isSafeInteger(usdPerHourMicros) || usdPerHourMicros < 0) return undefined
  if (!Number.isFinite(seconds) || seconds < 0) return undefined
  const wholeSeconds = BigInt(Math.ceil(seconds))
  const total = (BigInt(usdPerHourMicros) * wholeSeconds + 3_599n) / 3_600n
  if (total > BigInt(Number.MAX_SAFE_INTEGER)) return undefined
  return Number(total)
}
