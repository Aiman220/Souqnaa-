import { Prisma } from '@prisma/client';
import { AppError } from '../middleware/error.middleware';

export type MoneyInput = Prisma.Decimal | number | string;

/** Parse API supplied YER monetary values using exact two-decimal validation. */
export function parseNonNegativeMoney(value: unknown, field = 'Amount'): number {
  return parseYERAmount(value, field);
}

/**
 * Parse a monetary value into an exact Prisma.Decimal without intermediate
 * binary float arithmetic, enforcing explicit scale and finiteness.
 */
export function parseExactDecimal(
  value: unknown,
  field = 'Amount',
  options: { allowNegative?: boolean; decimals?: number } = {}
): Prisma.Decimal {
  const decimals = options.decimals ?? 2;
  let dec: Prisma.Decimal;
  try {
    if (value instanceof Prisma.Decimal) {
      dec = value;
    } else if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new Error('non-finite');
      }
      dec = new Prisma.Decimal(value.toString());
    } else if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!trimmed || !/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        throw new Error('invalid');
      }
      dec = new Prisma.Decimal(trimmed);
    } else {
      throw new Error('unsupported');
    }
  } catch {
    throw new AppError(`${field} must be a valid finite decimal monetary value`, 400, 'INVALID_MONEY_AMOUNT');
  }

  if (!dec.isFinite()) {
    throw new AppError(`${field} must be finite`, 400, 'INVALID_MONEY_AMOUNT');
  }
  if (!options.allowNegative && dec.isNegative()) {
    throw new AppError(`${field} cannot be negative`, 400, 'NEGATIVE_MONEY_NOT_ALLOWED');
  }
  if ((dec.decimalPlaces() || 0) > decimals) {
    throw new AppError(`${field} exceeds allowed ${decimals} decimal places`, 400, 'MONEY_PRECISION_EXCEEDED');
  }
  return dec.toDecimalPlaces(decimals, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Formats an exact monetary value as a canonical fixed-decimal string (e.g. "1250.00")
 * for backward-compatible dual-field API serialization without binary float drift.
 */
export function toExactMoneyString(value: MoneyInput | null | undefined, decimals = 2): string | null {
  if (value === null || value === undefined) return null;
  const dec = value instanceof Prisma.Decimal
    ? value
    : typeof value === 'number'
      ? (Number.isFinite(value) ? new Prisma.Decimal(value.toString()) : null)
      : (() => {
          try {
            return new Prisma.Decimal(String(value).trim());
          } catch {
            return null;
          }
        })();
  if (!dec || !dec.isFinite()) return null;
  return dec.toFixed(decimals);
}

/**
 * Parse YER amounts using its two ISO 4217 minor-unit digits. Values are
 * validated as decimal text, scaled with BigInt, and bounded before conversion
 * to the Number-based Prisma Float schema used by the current application.
 */
export function parseYERAmount(
  value: unknown,
  field = 'Amount',
  options: { minMinorUnits?: bigint; maxMinorUnits?: bigint } = {}
): number {
  const raw = typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isFinite(value)
      ? value.toString()
      : '';
  if (raw.length > 32) {
    throw new AppError(`${field} exceeds the supported safe amount`, 400, 'MONEY_AMOUNT_OVERFLOW');
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) {
    throw new AppError(`${field} must be a non-negative YER amount with at most two decimal places`, 400, 'INVALID_MONEY_AMOUNT');
  }

  const whole = BigInt(match[1]);
  const fraction = BigInt((match[2] || '').padEnd(2, '0') || '0');
  const minorUnits = whole * 100n + fraction;
  const maximum = options.maxMinorUnits ?? BigInt(Number.MAX_SAFE_INTEGER);
  if (minorUnits > maximum || minorUnits > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new AppError(`${field} exceeds the supported safe amount`, 400, 'MONEY_AMOUNT_OVERFLOW');
  }
  if (options.minMinorUnits !== undefined && minorUnits < options.minMinorUnits) {
    throw new AppError(`${field} is below the permitted minimum`, 400, 'MONEY_AMOUNT_TOO_SMALL');
  }

  return Number(minorUnits) / 100;
}

/** Parse YER API input as Prisma Decimal without a Number conversion. */
export function parseYERAmountDecimal(
  value: unknown,
  field = 'Amount',
  options: { minMinorUnits?: bigint; maxMinorUnits?: bigint } = {}
): Prisma.Decimal {
  const raw = typeof value === 'string'
    ? value.trim()
    : typeof value === 'number' && Number.isFinite(value)
      ? value.toString()
      : '';
  if (raw.length > 64) {
    throw new AppError(`${field} exceeds the supported safe amount`, 400, 'MONEY_AMOUNT_OVERFLOW');
  }
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(raw);
  if (!match) {
    throw new AppError(`${field} must be a non-negative YER amount with at most two decimal places`, 400, 'INVALID_MONEY_AMOUNT');
  }

  const minorUnits = BigInt(match[1]) * 100n + BigInt((match[2] || '').padEnd(2, '0') || '0');
  const maximum = options.maxMinorUnits ?? (10n ** 24n) - 1n; // NUMERIC(24,2)
  if (minorUnits > maximum) {
    throw new AppError(`${field} exceeds the supported safe amount`, 400, 'MONEY_AMOUNT_OVERFLOW');
  }
  if (options.minMinorUnits !== undefined && minorUnits < options.minMinorUnits) {
    throw new AppError(`${field} is below the permitted minimum`, 400, 'MONEY_AMOUNT_TOO_SMALL');
  }

  return new Prisma.Decimal(`${BigInt(match[1]).toString()}.${(match[2] || '').padEnd(2, '0') || '00'}`);
}
