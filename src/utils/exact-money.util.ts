import { Prisma } from '@prisma/client';
import { AppError } from '../middleware/error.middleware';

/**
 * Explicit currency policy currently supported by the financial API.
 * This list is intentionally closed: a currency must be added with its
 * verified minor-unit scale before it can enter a monetary workflow.
 */
export const SUPPORTED_MONEY_CURRENCIES = {
  YER: 2,
  SAR: 2,
} as const;

export type MoneyCurrency = keyof typeof SUPPORTED_MONEY_CURRENCIES;
export type ExactMoneyInput = Prisma.Decimal | string;

const NUMERIC_24_2_LIMIT = new Prisma.Decimal('10000000000000000000000');

export function moneyScale(currency: string): number {
  const normalized = currency.trim().toUpperCase();
  if (!Object.prototype.hasOwnProperty.call(SUPPORTED_MONEY_CURRENCIES, normalized)) {
    throw new AppError(`Unsupported currency: ${currency}`, 400, 'UNSUPPORTED_CURRENCY');
  }
  return SUPPORTED_MONEY_CURRENCIES[normalized as MoneyCurrency];
}

/**
 * Parse exact API monetary text. JavaScript numbers are rejected because the
 * original decimal text may already have been rounded before this function.
 */
export function parseExactMoney(
  value: unknown,
  currency: string,
  field = 'Amount',
  options: { allowNegative?: boolean } = {}
): Prisma.Decimal {
  const scale = moneyScale(currency);
  let decimal: Prisma.Decimal;

  if (value instanceof Prisma.Decimal) {
    decimal = value;
  } else if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim())) {
    decimal = new Prisma.Decimal(value.trim());
  } else {
    throw new AppError(`${field} must be supplied as exact decimal text`, 400, 'INVALID_MONEY_AMOUNT');
  }

  if (!decimal.isFinite()) {
    throw new AppError(`${field} must be finite`, 400, 'INVALID_MONEY_AMOUNT');
  }
  if (!options.allowNegative && decimal.isNegative()) {
    throw new AppError(`${field} cannot be negative`, 400, 'NEGATIVE_MONEY_NOT_ALLOWED');
  }
  if (decimal.decimalPlaces() > scale) {
    throw new AppError(`${field} exceeds ${scale} fractional digits for ${currency}`, 400, 'MONEY_PRECISION_EXCEEDED');
  }
  if (decimal.abs().greaterThanOrEqualTo(NUMERIC_24_2_LIMIT)) {
    throw new AppError(`${field} exceeds NUMERIC(24,${scale}) range`, 400, 'MONEY_AMOUNT_OVERFLOW');
  }

  return decimal;
}

/** Exact addition with no rounding. */
export function addMoney(a: Prisma.Decimal, b: Prisma.Decimal): Prisma.Decimal {
  return a.plus(b);
}

/** Exact subtraction with no rounding. */
export function subtractMoney(a: Prisma.Decimal, b: Prisma.Decimal): Prisma.Decimal {
  return a.minus(b);
}

/** Exact multiplication; callers must choose an explicit posting boundary. */
export function multiplyMoney(a: Prisma.Decimal, b: Prisma.Decimal): Prisma.Decimal {
  return a.mul(b);
}

/** Round only at an explicit monetary posting/API boundary. */
export function roundMoney(value: Prisma.Decimal, currency: string): Prisma.Decimal {
  return value.toDecimalPlaces(moneyScale(currency), Prisma.Decimal.ROUND_HALF_UP);
}

/** Serialize monetary values to fixed decimal strings without Number conversion. */
export function serializeMoney(value: Prisma.Decimal, currency: string): string {
  const scale = moneyScale(currency);
  if (!value.isFinite() || value.decimalPlaces() > scale || value.abs().greaterThanOrEqualTo(NUMERIC_24_2_LIMIT)) {
    throw new AppError('Monetary value cannot be serialized within the currency policy', 500, 'MONEY_SERIALIZATION_FAILED');
  }
  return value.toFixed(scale);
}
