import { Prisma } from '@prisma/client';

export interface ExactMoneySerializationOptions {
  /**
   * When true, `Prisma.Decimal` fields are serialized as exact fixed-point
   * strings (e.g. `"12500.50"`). When false (backward-compatible v1 mode),
   * legacy numeric values are preserved when safe while an additive `<key>_exact`
   * string sibling is attached on the enclosing object.
   */
  preferExactStrings?: boolean;
}

function formatDecimalForKey(dec: Prisma.Decimal, key: string): string {
  const lower = key.toLowerCase();
  if (lower.includes('rate') || lower.includes('percentage')) {
    return dec.toString();
  }
  const scale = dec.decimalPlaces();
  return scale > 2 ? dec.toFixed(scale) : dec.toFixed(2);
}

/**
 * Recursively converts `Prisma.Decimal` (and `BigInt`) values into backward-compatible
 * JSON primitives plus additive `*_exact` decimal strings for Stage 2 migration safety.
 */
export function serializeFinancialPayload<T>(
  value: T,
  options: ExactMoneySerializationOptions = {},
  seen = new WeakSet<object>()
): T {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString() as unknown as T;
  if (value instanceof Date || value instanceof Prisma.Decimal) return value;
  if (typeof value !== 'object') return value;

  if (seen.has(value as object)) return value;
  seen.add(value as object);

  if (Array.isArray(value)) {
    return value.map((item) => serializeFinancialPayload(item, options, seen)) as unknown as T;
  }

  const input = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};

  for (const [key, raw] of Object.entries(input)) {
    if (raw instanceof Prisma.Decimal) {
      const exactStr = formatDecimalForKey(raw, key);
      if (options.preferExactStrings) {
        output[key] = exactStr;
      } else {
        const asNum = raw.toNumber();
        output[key] = Number.isFinite(asNum) ? asNum : exactStr;
      }
      if (!key.endsWith('_exact') && !Object.prototype.hasOwnProperty.call(input, `${key}_exact`)) {
        output[`${key}_exact`] = exactStr;
      }
    } else if (typeof raw === 'bigint') {
      output[key] = raw.toString();
    } else if (raw !== null && typeof raw === 'object' && !(raw instanceof Date)) {
      output[key] = serializeFinancialPayload(raw, options, seen);
    } else {
      output[key] = raw;
    }
  }

  return output as unknown as T;
}
