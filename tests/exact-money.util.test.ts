import assert from 'node:assert/strict';
import { Prisma } from '@prisma/client';
import {
  addMoney,
  moneyScale,
  parseExactMoney,
  roundMoney,
  serializeMoney,
} from '../src/utils/exact-money.util';

const yer = parseExactMoney('0.10', 'YER');
const sar = parseExactMoney('0.20', 'SAR');
assert.equal(addMoney(yer, sar).toString(), '0.3');
assert.equal(serializeMoney(roundMoney(addMoney(yer, sar), 'YER'), 'YER'), '0.30');
assert.equal(JSON.stringify({ amount: serializeMoney(yer, 'YER') }), '{"amount":"0.10"}');
assert.equal(moneyScale('yer'), 2);
assert.equal(serializeMoney(new Prisma.Decimal('9999999999999999999999.99'), 'YER'), '9999999999999999999999.99');

assert.throws(() => parseExactMoney(0.1, 'YER'), { code: 'INVALID_MONEY_AMOUNT' });
assert.throws(() => parseExactMoney('1.001', 'YER'), { code: 'MONEY_PRECISION_EXCEEDED' });
assert.throws(() => parseExactMoney('10000000000000000000000.00', 'YER'), { code: 'MONEY_AMOUNT_OVERFLOW' });
assert.throws(() => parseExactMoney('1.00', 'USD'), { code: 'UNSUPPORTED_CURRENCY' });
assert.throws(() => parseExactMoney('-0.01', 'YER'), { code: 'NEGATIVE_MONEY_NOT_ALLOWED' });
assert.equal(serializeMoney(parseExactMoney('-0.01', 'YER', 'Adjustment', { allowNegative: true }), 'YER'), '-0.01');

console.log('PASS exact money policy: currency scale, strict inputs, exact arithmetic, rounding boundary, and string serialization');
