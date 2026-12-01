import { Prisma } from '@prisma/client';

/**
 * Decimal-safe monetary arithmetic utility.
 * Operates on exact Prisma.Decimal values and integer minor units
 * (1/100th) to eliminate IEEE 754 binary floating-point drift.
 */
export class MoneyUtil {
  private static readonly FACTOR = 100;

  private static toDecimal(amount: Prisma.Decimal | number | string | null | undefined): Prisma.Decimal | null {
    if (amount == null) return null;
    if (amount instanceof Prisma.Decimal) {
      return amount.isFinite() ? amount : null;
    }
    if (typeof amount === 'number') {
      return Number.isFinite(amount) ? new Prisma.Decimal(amount.toString()) : null;
    }
    if (typeof amount === 'string') {
      const trimmed = amount.trim();
      if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) return null;
      return new Prisma.Decimal(trimmed);
    }
    return null;
  }

  /** Convert numeric, Decimal, or decimal-string amount to integer minor units (rounded HALF_UP) */
  static toMinorUnits(amount: Prisma.Decimal | number | string | null | undefined): number {
    const dec = MoneyUtil.toDecimal(amount);
    if (!dec) return 0;
    return dec
      .mul(MoneyUtil.FACTOR)
      .toDecimalPlaces(0, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  /** Convert integer minor units back to decimal number rounded to 2 decimal places */
  static fromMinorUnits(minorUnits: number): number {
    if (!Number.isFinite(minorUnits)) return 0;
    return new Prisma.Decimal(Math.round(minorUnits))
      .div(MoneyUtil.FACTOR)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  /** Decimal-safe multiplication of price by quantity */
  static multiply(price: Prisma.Decimal | number | string, quantity: Prisma.Decimal | number | string): number {
    const priceDec = MoneyUtil.toDecimal(price);
    const qtyDec = MoneyUtil.toDecimal(quantity);
    if (!priceDec || !qtyDec || qtyDec.lte(0)) return 0;
    return priceDec
      .mul(qtyDec)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  /** Decimal-safe addition of multiple monetary amounts */
  static add(...amounts: (Prisma.Decimal | number | string | null | undefined)[]): number {
    let sum = new Prisma.Decimal(0);
    for (const amount of amounts) {
      const dec = MoneyUtil.toDecimal(amount);
      if (dec) sum = sum.plus(dec);
    }
    return sum.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
  }

  /** Decimal-safe subtraction: a - b */
  static subtract(a: Prisma.Decimal | number | string, b: Prisma.Decimal | number | string): number {
    const aDec = MoneyUtil.toDecimal(a) ?? new Prisma.Decimal(0);
    const bDec = MoneyUtil.toDecimal(b) ?? new Prisma.Decimal(0);
    return aDec.minus(bDec).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toNumber();
  }

  /** Decimal-safe percentage calculation (e.g. discount or tax) */
  static percentage(amount: Prisma.Decimal | number | string, percent: Prisma.Decimal | number | string): number {
    const amountDec = MoneyUtil.toDecimal(amount);
    const pctDec = MoneyUtil.toDecimal(percent);
    if (!amountDec || !pctDec || pctDec.lte(0)) return 0;
    return amountDec
      .mul(pctDec)
      .div(100)
      .toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP)
      .toNumber();
  }

  /** Format amount as currency string with 2 decimal places */
  static format(amount: Prisma.Decimal | number | string, currency = 'ر.ي'): string {
    const val = MoneyUtil.fromMinorUnits(MoneyUtil.toMinorUnits(amount));
    return `${val.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })} ${currency}`;
  }
}
