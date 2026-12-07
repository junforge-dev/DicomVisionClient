export type FixedMeasurementPlaces = 0 | 1 | 2 | 3
const data = new DataView(new ArrayBuffer(8))

/** Fixed-point display of the exact binary64 value; never round an intermediate decimal. */
export function formatMeasurementNumber(value: number, places: FixedMeasurementPlaces): string {
  if (!Number.isFinite(value)) return '\u2014'
  data.setFloat64(0, Math.abs(value))
  const bits = data.getBigUint64(0)
  const exponent = Number(bits >> 52n)
  const fraction = bits & ((1n << 52n) - 1n)
  const significand = exponent === 0 ? fraction : fraction + (1n << 52n)
  const shift = Math.max(1, exponent) - 1023 - 52
  const scaled = significand * 10n ** BigInt(places)
  const denominator = 1n << BigInt(Math.max(0, -shift))
  let rounded = (scaled << BigInt(Math.max(0, shift))) / denominator
  const twiceRemainder = 2n * (scaled % denominator)
  if (twiceRemainder > denominator || (twiceRemainder === denominator && rounded % 2n === 1n)) rounded++
  const digits = rounded.toString().padStart(places + 1, '0')
  const sign = rounded !== 0n && value < 0 ? '-' : ''
  return sign + (places ? digits.slice(0,-places) + '.' + digits.slice(-places) : digits)
}
