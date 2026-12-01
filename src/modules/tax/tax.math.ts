/**
 * SOUQNAA Marketplace — Production-Grade Monetary & Tax Math Utility
 * Protects against floating-point inaccuracies, ensures deterministic rounding,
 * and maintains consistent precision across all marketplace financial calculations.
 */

import { Prisma, RoundingStrategy } from '@prisma/client';

export type DecimalInput = Prisma.Decimal | number | string;

export class TaxMath {
  private static readonly DEFAULT_DECIMALS = 2;

  public static toDecimal(value: DecimalInput): Prisma.Decimal {
    if (value instanceof Prisma.Decimal) {
      if (!value.isFinite()) {
        throw new RangeError('Financial calculations require finite decimal inputs.');
      }
      return value;
    }
    if (typeof value === 'number') {
      if (!Number.isFinite(value)) {
        throw new RangeError('Financial calculations require finite numeric inputs.');
      }
      return new Prisma.Decimal(value.toString());
    }
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (!/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
        throw new RangeError('Financial calculations require valid decimal strings.');
      }
      return new Prisma.Decimal(trimmed);
    }
    throw new RangeError('Unsupported financial input type.');
  }

  public static addExact(
    a: DecimalInput,
    b: DecimalInput,
    decimals: number = this.DEFAULT_DECIMALS,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP
  ): Prisma.Decimal {
    this.validateDecimals(decimals);
    return this.toDecimal(a)
      .plus(this.toDecimal(b))
      .toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
  }

  public static subtractExact(
    a: DecimalInput,
    b: DecimalInput,
    decimals: number = this.DEFAULT_DECIMALS,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP
  ): Prisma.Decimal {
    this.validateDecimals(decimals);
    return this.toDecimal(a)
      .minus(this.toDecimal(b))
      .toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
  }

  public static multiplyExact(
    a: DecimalInput,
    b: DecimalInput,
    decimals: number = this.DEFAULT_DECIMALS,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP
  ): Prisma.Decimal {
    this.validateDecimals(decimals);
    return this.toDecimal(a)
      .mul(this.toDecimal(b))
      .toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
  }

  public static divideExact(
    a: DecimalInput,
    b: DecimalInput,
    decimals: number = this.DEFAULT_DECIMALS,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP
  ): Prisma.Decimal {
    this.validateDecimals(decimals);
    const divisor = this.toDecimal(b);
    if (divisor.isZero()) throw new RangeError('Financial division by zero is not valid.');
    return this.toDecimal(a)
      .div(divisor)
      .toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
  }

  public static sumExact(
    values: DecimalInput[],
    decimals: number = this.DEFAULT_DECIMALS,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP
  ): Prisma.Decimal {
    this.validateDecimals(decimals);
    let acc = new Prisma.Decimal(0);
    for (const v of values) {
      acc = acc.plus(this.toDecimal(v));
    }
    return acc.toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
  }

  private static decimal(value: number): Prisma.Decimal {
    return this.toDecimal(value);
  }

  private static validateDecimals(decimals: number): void {
    if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 12) {
      throw new RangeError('Financial precision must be an integer between 0 and 12 decimal places.');
    }
  }

  private static decimalRoundingMode(strategy: RoundingStrategy) {
    switch (strategy) {
      case RoundingStrategy.HALF_DOWN:
        return Prisma.Decimal.ROUND_HALF_DOWN;
      case RoundingStrategy.FLOOR:
        return Prisma.Decimal.ROUND_FLOOR;
      case RoundingStrategy.CEILING:
        return Prisma.Decimal.ROUND_CEIL;
      case RoundingStrategy.HALF_UP:
      default:
        return Prisma.Decimal.ROUND_HALF_UP;
    }
  }

  private static toSafeNumber(value: Prisma.Decimal, decimals: number, strategy: RoundingStrategy): number {
    this.validateDecimals(decimals);
    const rounded = value.toDecimalPlaces(decimals, this.decimalRoundingMode(strategy));
    const scaled = rounded.mul(new Prisma.Decimal(10).pow(decimals));
    if (!scaled.isInteger() || scaled.abs().greaterThan(Number.MAX_SAFE_INTEGER)) {
      throw new RangeError('Financial amount exceeds the safe numeric range.');
    }
    const result = rounded.toNumber();
    if (!Number.isFinite(result)) {
      throw new RangeError('Financial amount cannot be represented safely as a number.');
    }
    return result;
  }

  /**
   * Safe financial addition avoiding 0.1 + 0.2 = 0.30000000000000004
   */
  public static add(a: number, b: number, decimals: number = this.DEFAULT_DECIMALS): number {
    return this.toSafeNumber(this.decimal(a).plus(this.decimal(b)), decimals, RoundingStrategy.HALF_UP);
  }

  /**
   * Safe financial subtraction
   */
  public static subtract(a: number, b: number, decimals: number = this.DEFAULT_DECIMALS): number {
    return this.toSafeNumber(this.decimal(a).minus(this.decimal(b)), decimals, RoundingStrategy.HALF_UP);
  }

  /**
   * Safe financial multiplication
   */
  public static multiply(a: number, b: number, decimals: number = this.DEFAULT_DECIMALS): number {
    return this.toSafeNumber(this.decimal(a).mul(this.decimal(b)), decimals, RoundingStrategy.HALF_UP);
  }

  /**
   * Safe financial division
   */
  public static divide(a: number, b: number, decimals: number = this.DEFAULT_DECIMALS): number {
    const divisor = this.decimal(b);
    if (divisor.isZero()) throw new RangeError('Financial division by zero is not valid.');
    return this.toSafeNumber(this.decimal(a).div(divisor), decimals, RoundingStrategy.HALF_UP);
  }

  /**
   * Deterministic financial rounding according to platform accounting strategy
   */
  public static round(
    amount: number,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP,
    decimals: number = this.DEFAULT_DECIMALS
  ): number {
    return this.toSafeNumber(this.decimal(amount), decimals, strategy);
  }

  /**
   * Calculate exclusive tax:
   * Tax = taxableAmount * rate
   */
  public static calculateExclusiveTax(
    taxableAmount: number,
    rate: number,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP,
    decimals: number = this.DEFAULT_DECIMALS
  ): number {
    if (taxableAmount <= 0 || rate <= 0) return 0;
    const rawTax = this.decimal(taxableAmount).mul(this.decimal(rate));
    return this.toSafeNumber(rawTax, decimals, strategy);
  }

  /**
   * Calculate inclusive tax:
   * Net = grossAmount / (1 + rate)
   * Tax = grossAmount - Net
   */
  public static extractInclusiveTax(
    grossAmount: number,
    rate: number,
    strategy: RoundingStrategy = RoundingStrategy.HALF_UP,
    decimals: number = this.DEFAULT_DECIMALS
  ): { netAmount: number; taxAmount: number } {
    if (grossAmount <= 0 || rate <= 0) {
      return { netAmount: Math.max(0, grossAmount), taxAmount: 0 };
    }
    const divisor = new Prisma.Decimal(1).plus(this.decimal(rate));
    const net = this.decimal(grossAmount).div(divisor);
    const roundedNet = this.toSafeNumber(net, decimals, strategy);
    const roundedTax = this.subtract(grossAmount, roundedNet, decimals);
    return {
      netAmount: roundedNet,
      taxAmount: Math.max(0, roundedTax),
    };
  }

  /**
   * Clamp a monetary amount to non-negative
   */
  public static nonNegative(amount: number): number {
    return Math.max(0, this.round(amount));
  }
}
