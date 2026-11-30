import { AppError } from '../middleware/error.middleware';

/** Parse API supplied YER monetary values using exact two-decimal validation. */
export function parseNonNegativeMoney(value: unknown, field = 'Amount'): number {
  return parseYERAmount(value, field);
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
