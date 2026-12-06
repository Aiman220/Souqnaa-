import assert from 'assert';
import { RoundingStrategy } from '@prisma/client';
import { TaxMath } from '../src/modules/tax/tax.math';
import { parseNonNegativeMoney, parseYERAmount, parseYERAmountDecimal } from '../src/utils/non-negative-money.util';

// Regression invariant for ratio rates with more precision than two decimals.
// Regression for the former behavior that rounded 0.105 to 0.11 before multiplication.
const commissionBase = 1000;
const commissionRate = 0.105;
const expectedCommission = 105;
const actualCommission = TaxMath.multiply(commissionBase, commissionRate);

assert.strictEqual(
  actualCommission,
  expectedCommission,
  `A 10.5% commission on 1,000 must be 105; got ${actualCommission}`
);

assert.strictEqual(TaxMath.add(0.1, 0.2), 0.3);
assert.strictEqual(TaxMath.multiply(12.5, 0.085), 1.06);
assert.strictEqual(TaxMath.round(1.005), 1.01);
assert.strictEqual(TaxMath.round(1.005, RoundingStrategy.HALF_DOWN), 1);
assert.strictEqual(TaxMath.round(1.001, RoundingStrategy.FLOOR), 1);
assert.strictEqual(TaxMath.round(1.001, RoundingStrategy.CEILING), 1.01);
assert.throws(() => TaxMath.multiply(100, Number.NaN), RangeError);
assert.throws(() => TaxMath.add(Number.POSITIVE_INFINITY, 1), RangeError);
assert.throws(() => TaxMath.round(Number.MAX_VALUE), RangeError);
assert.strictEqual(parseYERAmount('1000.01'), 1000.01);
assert.strictEqual(parseYERAmount('0'), 0);
assert.strictEqual(parseNonNegativeMoney('17.25', 'Product price'), 17.25);
assert.strictEqual(parseYERAmount(1000, 'Withdrawal', { minMinorUnits: 100000n }), 1000);
assert.strictEqual(parseYERAmountDecimal('9999999999999999999999.99').toFixed(2), '9999999999999999999999.99');
assert.strictEqual(parseYERAmountDecimal('1000.01').toFixed(2), '1000.01');
assert.throws(() => parseYERAmountDecimal('1000.001'), /two decimal places/);
assert.throws(() => parseYERAmountDecimal('1000', 'Withdrawal', { minMinorUnits: 100001n }), /below the permitted minimum/);
assert.throws(() => parseYERAmountDecimal('10000000000000000000000.00'), /supported safe amount/);
assert.throws(() => parseYERAmount('1000.001'), /two decimal places/);
assert.throws(() => parseNonNegativeMoney('1.001', 'Product price'), /two decimal places/);
assert.throws(() => parseYERAmount('9'.repeat(1000)), /supported safe amount/);
assert.throws(() => parseYERAmount('1e3'), /two decimal places/);
assert.throws(() => parseYERAmount('-1'), /two decimal places/);
assert.throws(() => parseYERAmount('NaN'), /two decimal places/);
assert.throws(() => parseYERAmount(Number.MAX_VALUE), /two decimal places/);

console.log('Commission precision and YER amount validation regressions passed (26 assertions).');
