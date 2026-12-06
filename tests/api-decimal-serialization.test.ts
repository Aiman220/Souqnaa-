import { Prisma } from '@prisma/client';
import { serializeFinancialPayload } from '../src/utils/exact-money-response.util';
import { ResponseUtil } from '../src/utils/response.util';

function assert(cond: boolean, msg: string) {
  if (!cond) throw new Error(`Assertion failed: ${msg}`);
  console.log(`  PASS: ${msg}`);
}

async function run() {
  const prismaPayload = {
    order: {
      id: 'ord-api-1',
      subtotal: new Prisma.Decimal('20000.50'),
      deliveryFee: new Prisma.Decimal('1500.25'),
      taxAmount: new Prisma.Decimal('0.00'),
      total: new Prisma.Decimal('21500.75'),
    },
    seller: {
      commissionRate: new Prisma.Decimal('0.10000000'),
    },
    wallet: {
      availableBalance: new Prisma.Decimal('54000.75'),
      pendingBalance: new Prisma.Decimal('1200.00'),
    },
    settlement: {
      netSettlementAmount: new Prisma.Decimal('18000.50'),
      payableSettlementAmount: new Prisma.Decimal('16200.45'),
    },
  };

  // 1. Legacy v1 client compatibility (numbers preserved + *_exact strings attached)
  const legacy: any = serializeFinancialPayload(prismaPayload, { preferExactStrings: false });
  assert(legacy.order.subtotal === 20000.5 && legacy.order.subtotal_exact === '20000.50', 'Legacy response emits number subtotal + exact string');
  assert(legacy.order.total === 21500.75 && legacy.order.total_exact === '21500.75', 'Legacy response emits number total + exact string');
  assert(legacy.wallet.availableBalance === 54000.75 && legacy.wallet.availableBalance_exact === '54000.75', 'Legacy wallet balance preserves number + _exact string');
  assert(legacy.settlement.payableSettlementAmount_exact === '16200.45', 'Settlement payable emits _exact string');

  // 2. Exact-string opt-in mode (X-Exact-Money: string / ?exactMoney=string)
  const exact: any = serializeFinancialPayload(prismaPayload, { preferExactStrings: true });
  assert(exact.order.subtotal === '20000.50', 'Exact mode serializes subtotal as fixed decimal string');
  assert(exact.order.total === '21500.75', 'Exact mode serializes total as fixed decimal string');
  assert(exact.wallet.availableBalance === '54000.75', 'Exact mode serializes wallet balance as decimal string');
  assert(exact.seller.commissionRate === '0.1', 'Exact mode preserves rate scale cleanly');

  // 3. ResponseUtil integration check with Express mock res + request header
  let capturedStatus = 0;
  let capturedBody: any = null;
  const mockRes: any = {
    req: { headers: { 'x-request-id': 'req-1', 'x-exact-money': 'string' }, query: {} },
    status(code: number) {
      capturedStatus = code;
      return this;
    },
    json(body: any) {
      capturedBody = body;
      return this;
    },
  };
  ResponseUtil.success(mockRes, prismaPayload, 'OK');
  assert(capturedStatus === 200 && capturedBody.success === true, 'ResponseUtil.success returns 200 payload');
  assert(capturedBody.data.order.total === '21500.75' && capturedBody.data.order.total_exact === '21500.75', 'ResponseUtil honors X-Exact-Money header cleanly');

  let legacyBody: any = null;
  const mockLegacyRes: any = {
    req: { headers: { 'x-request-id': 'req-2' }, query: {} },
    status() { return this; },
    json(body: any) { legacyBody = body; return this; },
  };
  ResponseUtil.success(mockLegacyRes, prismaPayload, 'OK');
  assert(legacyBody.data.order.total === 21500.75 && legacyBody.data.order.total_exact === '21500.75', 'ResponseUtil keeps backward compatibility for old clients by default');

  console.log('\nALL API DECIMAL SERIALIZATION & CLIENT COMPATIBILITY CHECKS PASSED.');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
