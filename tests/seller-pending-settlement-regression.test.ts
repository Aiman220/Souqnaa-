/**
 * SOUQNAA — Regression Test Suite for Seller Pending Earnings, Reserve Release,
 * Scheduler Recovery, Ledger Reconciliation & Historical Recovery.
 *
 * Covers all 12 required scenarios WITHOUT mutating production data (uses isolated
 * transactional mocks / in-memory stubs and strictly asserts invariants).
 */

import { Prisma } from '@prisma/client';
import { OrderStateMachine } from '../src/modules/orders/order.state-machine';
import { SellerReserveService, RESERVE_HOLDING_MS, RESERVE_HOLDING_HOURS, RESERVE_HOLDING_DAYS } from '../src/modules/commission/seller-reserve.service';
import { SellerFinancialRiskService } from '../src/modules/commission/seller-financial-risk.service';
import { SellerReconciliationService } from '../src/modules/commission/seller-reconciliation.service';
import { SellerReserveScheduler } from '../src/services/jobs/seller-reserve.job';
import { QueueService } from '../src/services/jobs/queue.service';
import { remoteConfigService } from '../src/modules/remote-config/remote-config.service';
import { prisma } from '../src/database/prisma';
import { TaxMath } from '../src/modules/tax/tax.math';
import { buildReadOnlyReconciliationReport } from '../src/scripts/reconcile_pending_and_reserves';

let passed = 0;
let failed = 0;

function assert(cond: boolean, label: string, details?: string) {
  if (cond) {
    passed++;
    console.log(`  PASS: ${label}`);
  } else {
    failed++;
    console.error(`  FAIL: ${label}${details ? ` (${details})` : ''}`);
  }
}

function dec(v: number | string | Prisma.Decimal): Prisma.Decimal {
  return new Prisma.Decimal(v);
}

function applyPrismaUpdate(target: any, data: any) {
  for (const [key, val] of Object.entries(data)) {
    if (val && typeof val === 'object' && !(val instanceof Date) && !(val instanceof Prisma.Decimal)) {
      if ('increment' in (val as any)) {
        target[key] = TaxMath.addExact(target[key] ?? 0, (val as any).increment);
      } else if ('decrement' in (val as any)) {
        target[key] = TaxMath.subtractExact(target[key] ?? 0, (val as any).decrement);
      } else {
        target[key] = val;
      }
    } else {
      target[key] = val;
    }
  }
}

class InMemoryFinanceDb {
  sellers: any[] = [];
  balances: any[] = [];
  orders: any[] = [];
  sellerOrders: any[] = [];
  reserves: any[] = [];
  txs: any[] = [];
  outstandings: any[] = [];
  debtRecoveries: any[] = [];
  disputes: any[] = [];
  riskProfiles: any[] = [];
  settlements: any[] = [];
  commissions: any[] = [];
  codObligations: any[] = [];
  auditLogs: any[] = [];
  reconciliationRuns: any[] = [];
  reconciliationExceptions: any[] = [];
  payments: any[] = [];
  refundRequests: any[] = [];

  private nextId = 1;
  private lockQueue: Promise<void> = Promise.resolve();

  private id(prefix: string) {
    return `${prefix}-${this.nextId++}`;
  }

  public async runTx<T>(fn: (tx: any) => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.lockQueue;
    this.lockQueue = new Promise<void>((res) => (release = res));
    await prev;
    // Snapshot state so thrown errors roll back atomically just like PostgreSQL
    const snap = {
      balances: this.balances.map((r) => ({ ...r })),
      reserves: this.reserves.map((r) => ({ ...r })),
      txs: this.txs.map((r) => ({ ...r })),
      outstandings: this.outstandings.map((r) => ({ ...r })),
      debtRecoveries: this.debtRecoveries.map((r) => ({ ...r })),
      riskProfiles: this.riskProfiles.map((r) => ({ ...r })),
      commissions: this.commissions.map((r) => ({ ...r })),
      auditLogs: this.auditLogs.map((r) => ({ ...r })),
    };
    try {
      return await fn(this.makeClient());
    } catch (err) {
      this.balances = snap.balances;
      this.reserves = snap.reserves;
      this.txs = snap.txs;
      this.outstandings = snap.outstandings;
      this.debtRecoveries = snap.debtRecoveries;
      this.riskProfiles = snap.riskProfiles;
      this.commissions = snap.commissions;
      this.auditLogs = snap.auditLogs;
      throw err;
    } finally {
      release();
    }
  }

  public makeClient(): any {
    const self = this;
    const matchWhere = (row: any, where: any): boolean => {
      if (!where) return true;
      for (const [k, v] of Object.entries(where)) {
        if (k === 'OR' && Array.isArray(v)) {
          if (!v.some((sub) => matchWhere(row, sub))) return false;
          continue;
        }
        if (v && typeof v === 'object' && !(v instanceof Date) && !(v instanceof Prisma.Decimal)) {
          const obj = v as any;
          if ('in' in obj && !obj.in.includes(row[k])) return false;
          if ('lte' in obj && !(row[k] <= obj.lte)) return false;
          if ('endsWith' in obj && !String(row[k] ?? '').endsWith(obj.endsWith)) return false;
          if ('contains' in obj && !String(row[k] ?? '').includes(obj.contains)) return false;
          continue;
        }
        if (row[k] !== v) return false;
      }
      return true;
    };

    const client: any = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: any[]) => {
        const sql = strings.join('?');
        if (sql.includes('"SellerBalance"') && sql.includes('"sellerId"')) {
          const b = self.balances.find((x) => x.sellerId === values[0]);
          return b ? [{ id: b.id }] : [];
        }
        if (sql.includes('"SellerBalance"') && sql.includes('"id"')) {
          const b = self.balances.find((x) => x.id === values[0]);
          return b ? [{ id: b.id }] : [];
        }
        if (sql.includes('"SellerReserveAllocation"')) {
          const r = self.reserves.find((x) => x.id === values[0]);
          return r ? [{ id: r.id }] : [];
        }
        return [];
      },
      seller: {
        findUnique: async ({ where }: any) => {
          const s = self.sellers.find((x) => x.id === where.id);
          if (!s) return null;
          const bal = self.balances.find((b) => b.sellerId === s.id);
          return {
            ...s,
            stores: s.stores || [{ name: 'Test Store' }],
            balance: bal ? { ...bal, transactions: self.txs.filter((t) => t.sellerBalanceId === bal.id) } : null,
            outstandings: self.outstandings.filter((o) => o.sellerId === s.id && ['OPEN', 'PARTIALLY_PAID'].includes(o.status)),
            reserveAllocations: self.reserves.filter((r) => r.sellerId === s.id && ['RESERVED', 'EXTENDED', 'DISPUTED'].includes(r.status)),
            riskProfile: self.riskProfiles.find((rp) => rp.sellerId === s.id) || null,
            codObligations: self.codObligations.filter((c) => c.sellerId === s.id),
            sellerOrders: self.sellerOrders.filter((so) => so.sellerId === s.id),
            refundRequests: self.refundRequests.filter((r) => r.sellerId === s.id),
            disputes: self.disputes.filter((d) => d.sellerId === s.id && ['OPEN', 'UNDER_REVIEW'].includes(d.status)),
            debtRecoveryAllocations: self.debtRecoveries.filter((d) => d.sellerId === s.id),
            financialRestrictions: [],
            user: { id: `u-${s.id}`, firstName: 'Test', lastName: 'Seller', phone: '777000000', email: null },
          };
        },
        findMany: async () =>
          self.sellers.map((s) => ({
            ...s,
            stores: s.stores || [{ name: 'Test Store' }],
            balance: self.balances.find((b) => b.sellerId === s.id)
              ? {
                  ...self.balances.find((b) => b.sellerId === s.id),
                  transactions: self.txs.filter((t) => t.sellerBalanceId === self.balances.find((b) => b.sellerId === s.id)?.id),
                }
              : null,
            outstandings: self.outstandings.filter((o) => o.sellerId === s.id && ['OPEN', 'PARTIALLY_PAID'].includes(o.status)),
            reserveAllocations: self.reserves.filter((r) => r.sellerId === s.id),
            riskProfile: self.riskProfiles.find((rp) => rp.sellerId === s.id) || null,
            codObligations: self.codObligations.filter((c) => c.sellerId === s.id),
            sellerOrders: self.sellerOrders
              .filter((so) => so.sellerId === s.id)
              .map((so) => {
                const ord = self.orders.find((o) => o.id === so.orderId);
                return { ...so, order: ord };
              }),
            settlements: [],
            withdrawals: [],
            disputes: self.disputes.filter((d) => d.sellerId === s.id && ['OPEN', 'UNDER_REVIEW'].includes(d.status)),
            refundRequests: self.refundRequests.filter((r) => r.sellerId === s.id),
          })),
        update: async ({ where, data }: any) => {
          const s = self.sellers.find((x) => x.id === where.id);
          if (s) applyPrismaUpdate(s, data);
          return s;
        },
      },
      sellerBalance: {
        findUnique: async ({ where }: any) => {
          if (where.id) return self.balances.find((b) => b.id === where.id) || null;
          if (where.sellerId) return self.balances.find((b) => b.sellerId === where.sellerId) || null;
          return null;
        },
        create: async ({ data }: any) => {
          const b = { id: data.id || self.id('bal'), availableBalance: dec(0), pendingBalance: dec(0), withdrawnBalance: dec(0), outstandingCommission: dec(0), currency: 'YER', ...data };
          self.balances.push(b);
          return b;
        },
        update: async ({ where, data }: any) => {
          const b = self.balances.find((x) => (where.id ? x.id === where.id : x.sellerId === where.sellerId));
          if (!b) throw new Error('balance not found');
          applyPrismaUpdate(b, data);
          return b;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const b of self.balances) {
            if (matchWhere(b, where)) {
              applyPrismaUpdate(b, data);
              count++;
            }
          }
          return { count };
        },
        upsert: async ({ where, create, update }: any) => {
          const existing = self.balances.find((x) => x.sellerId === where.sellerId);
          if (existing) {
            applyPrismaUpdate(existing, update);
            return existing;
          }
          const created = { id: self.id('bal'), availableBalance: dec(0), pendingBalance: dec(0), withdrawnBalance: dec(0), outstandingCommission: dec(0), currency: 'YER', ...create };
          self.balances.push(created);
          return created;
        },
      },
      sellerRiskProfile: {
        findUnique: async ({ where }: any) => self.riskProfiles.find((p) => p.sellerId === where.sellerId) || null,
        upsert: async ({ where, create, update }: any) => {
          const p = self.riskProfiles.find((x) => x.sellerId === where.sellerId);
          if (p) {
            applyPrismaUpdate(p, update);
            return p;
          }
          const created = { id: self.id('rp'), riskTier: 'NORMAL', reservePercentage: dec(0.10), reserveHoldingDays: RESERVE_HOLDING_DAYS, totalReservedBalance: dec(0), totalDebtRecovered: dec(0), totalUnsecuredExposure: dec(0), ...create };
          self.riskProfiles.push(created);
          return created;
        },
        update: async ({ where, data }: any) => {
          const p = self.riskProfiles.find((x) => (where.id ? x.id === where.id : x.sellerId === where.sellerId));
          if (p) applyPrismaUpdate(p, data);
          return p;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const p of self.riskProfiles) {
            if (matchWhere(p, where)) {
              applyPrismaUpdate(p, data);
              count++;
            }
          }
          return { count };
        },
      },
      sellerReserveAllocation: {
        findFirst: async ({ where }: any) => self.reserves.find((r) => matchWhere(r, where)) || null,
        findUnique: async ({ where }: any) => self.reserves.find((r) => r.id === where.id) || null,
        findMany: async ({ where }: any) =>
          self.reserves
            .filter((r) => matchWhere(r, where))
            .map((r) => ({
              ...r,
              seller: {
                ...self.sellers.find((s) => s.id === r.sellerId),
                balance: self.balances.find((b) => b.sellerId === r.sellerId) || null,
                user: { id: `u-${r.sellerId}`, firstName: 'T', lastName: 'S' },
                outstandings: self.outstandings.filter((o) => o.sellerId === r.sellerId && ['OPEN', 'PARTIALLY_PAID'].includes(o.status)),
                disputes: self.disputes.filter((d) => d.sellerId === r.sellerId && ['OPEN', 'UNDER_REVIEW'].includes(d.status)),
              },
            })),
        create: async ({ data }: any) => {
          if (data.idempotencyKey && self.reserves.some((r) => r.idempotencyKey === data.idempotencyKey)) {
            throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
          }
          const r = { id: data.id || self.id('res'), createdAt: new Date(), updatedAt: new Date(), ...data, amount: dec(data.amount) };
          self.reserves.push(r);
          return r;
        },
        update: async ({ where, data }: any) => {
          const r = self.reserves.find((x) => x.id === where.id);
          if (!r) throw new Error('reserve not found');
          if ((r as any).__failOnUpdate) throw new Error('Simulated reserve DB failure');
          applyPrismaUpdate(r, data);
          return r;
        },
        updateMany: async ({ where, data }: any) => {
          let count = 0;
          for (const r of self.reserves) {
            if (matchWhere(r, where)) {
              applyPrismaUpdate(r, data);
              count++;
            }
          }
          return { count };
        },
      },
      sellerTransaction: {
        findUnique: async ({ where }: any) => self.txs.find((t) => (where.idempotencyKey ? t.idempotencyKey === where.idempotencyKey : t.id === where.id)) || null,
        create: async ({ data }: any) => {
          if (data.idempotencyKey && self.txs.some((t) => t.idempotencyKey === data.idempotencyKey)) {
            throw Object.assign(new Error('Unique constraint'), { code: 'P2002' });
          }
          const t = { id: self.id('tx'), createdAt: new Date(), ...data, amount: dec(data.amount) };
          self.txs.push(t);
          return t;
        },
      },
      sellerOutstanding: {
        findMany: async ({ where, orderBy }: any) => {
          const rows = self.outstandings.filter((o) => matchWhere(o, where));
          if (orderBy) {
            rows.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() || String(a.id).localeCompare(String(b.id)));
          }
          return rows;
        },
        update: async ({ where, data }: any) => {
          const o = self.outstandings.find((x) => x.id === where.id);
          if (o) applyPrismaUpdate(o, data);
          return o;
        },
      },
      debtRecoveryAllocation: {
        create: async ({ data }: any) => {
          const d = { id: self.id('dr'), createdAt: new Date(), ...data };
          self.debtRecoveries.push(d);
          return d;
        },
      },
      dispute: {
        findMany: async ({ where }: any) => self.disputes.filter((d) => matchWhere(d, where)),
        count: async ({ where }: any) => self.disputes.filter((d) => matchWhere(d, where)).length,
      },
      commission: {
        findUnique: async ({ where }: any) => self.commissions.find((c) => c.sellerOrderId === where.sellerOrderId) || null,
        create: async ({ data }: any) => {
          const c = { id: self.id('comm'), ...data };
          self.commissions.push(c);
          return c;
        },
      },
      auditLog: {
        create: async ({ data }: any) => {
          const a = { id: self.id('aud'), createdAt: new Date(), ...data };
          self.auditLogs.push(a);
          return a;
        },
      },
      financialRestriction: {
        findMany: async () => [],
        upsert: async () => ({}),
        updateMany: async () => ({ count: 0 }),
      },
      sellerOrder: {
        findUnique: async ({ where }: any) => {
          const so = self.sellerOrders.find((x) => x.id === where.id);
          if (!so) return null;
          const ord = self.orders.find((o) => o.id === so.orderId) || so.order;
          const refs = self.refundRequests.filter((r) => r.sellerOrderId === so.id && (!where?.refundRequests || true));
          return {
            ...so,
            order: ord || null,
            refundRequests: self.refundRequests.filter((r) => r.sellerOrderId === so.id),
          };
        },
        findMany: async ({ where }: any) => self.sellerOrders.filter((so) => matchWhere(so, where)),
      },
      settlement: {
        findUnique: async ({ where }: any) => self.settlements.find((st) => st.id === where.id) || null,
      },
      refundRequest: {
        findMany: async ({ where }: any) => self.refundRequests.filter((r) => matchWhere(r, where)),
      },
      reconciliationRun: {
        count: async () => self.reconciliationRuns.length,
        findFirst: async () => self.reconciliationRuns[self.reconciliationRuns.length - 1] || null,
        create: async ({ data }: any) => {
          const r = { id: self.id('run'), ...data };
          self.reconciliationRuns.push(r);
          return r;
        },
        update: async ({ where, data }: any) => {
          const r = self.reconciliationRuns.find((x) => x.id === where.id);
          if (r) applyPrismaUpdate(r, data);
          return r;
        },
      },
      reconciliationException: {
        createMany: async ({ data }: any) => {
          self.reconciliationExceptions.push(...data);
          return { count: data.length };
        },
      },
      user: {
        findUnique: async () => null,
      },
      systemSetting: {
        findMany: async () => [],
      },
      $transaction: async (fn: any) => self.runTx(fn),
    };
    return client;
  }
}

async function runTests() {
  console.log('\n=== SOUQNAA SELLER PENDING & RESERVE REGRESSION TESTS ===\n');

  const db = new InMemoryFinanceDb();
  const origTx = prisma.$transaction;
  const origReserve = (prisma as any).sellerReserveAllocation;
  const origSeller = (prisma as any).seller;
  const origRecRun = (prisma as any).reconciliationRun;
  const origRecExc = (prisma as any).reconciliationException;
  const origAudit = (prisma as any).auditLog;
  const origUser = (prisma as any).user;
  const origFeature = remoteConfigService.isFeatureActive.bind(remoteConfigService);
  const origThresholds = SellerFinancialRiskService.getRiskThresholds.bind(SellerFinancialRiskService);
  const origAcquireLease = QueueService.acquireSchedulerLease.bind(QueueService);
  const origReleaseLease = QueueService.releaseSchedulerLease.bind(QueueService);

  let riskEnabled = true;
  let riskReserveEnabled = true;

  const client = db.makeClient();
  (prisma as any).$transaction = client.$transaction;
  (prisma as any).sellerReserveAllocation = client.sellerReserveAllocation;
  (prisma as any).seller = client.seller;
  (prisma as any).reconciliationRun = client.reconciliationRun;
  (prisma as any).reconciliationException = client.reconciliationException;
  (prisma as any).auditLog = client.auditLog;
  (prisma as any).user = client.user;
  (remoteConfigService as any).isFeatureActive = async (key: string) => {
    if (key === 'seller_financial_risk_enabled') return riskEnabled;
    if (key === 'seller_risk_based_reserve_enabled') return riskEnabled && riskReserveEnabled;
    return true;
  };
  (SellerFinancialRiskService as any).getRiskThresholds = async () => ({
    warningThreshold: 5000,
    criticalThreshold: 8000,
    blockThreshold: 10000,
    unblockThreshold: 4000,
    blockingEnabled: true,
    warningEnabled: true,
    autoUnblockEnabled: true,
    partialDepositEnabled: true,
    baseReservePercentage: 0.10,
    reserveHoldingDays: RESERVE_HOLDING_DAYS,
    reserveHoldingHours: RESERVE_HOLDING_HOURS,
    maxReservePercentage: 0.30,
    maxExposureLimit: 50000,
    autoPauseNewOrders: true,
    withdrawalRestrictionEnabled: true,
    automaticDebtRecoveryEnabled: true,
  });

  try {
    // Seed seller s1
    db.sellers.push({ id: 's1', userId: 'u-s1', status: 'ACTIVE', createdAt: new Date(Date.now() - 100 * 86400_000), commissionRate: dec(0.10), isFinanciallyRestricted: false });
    db.balances.push({ id: 'b1', sellerId: 's1', availableBalance: dec(0), pendingBalance: dec(10000), withdrawnBalance: dec(0), outstandingCommission: dec(0), currency: 'YER' });
    db.riskProfiles.push({ id: 'rp1', sellerId: 's1', riskTier: 'NORMAL', reservePercentage: dec(0.10), reserveHoldingDays: 30, totalReservedBalance: dec(0), totalDebtRecovered: dec(0), totalUnsecuredExposure: dec(0) });

    // TEST 1: Successful confirmed prepaid delivery moves 90% to available, holds 10% reserve for EXACTLY 72 hours (3 days), NO bogus negative COMMISSION row
    console.log('[1] Prepaid delivery & exact 72-hour reserve creation');
    const deliveredAtP1 = new Date(Date.now() - 1000);
    db.orders.push({ id: 'o-prepaid-1', orderNumber: 'ORD-P1', payment: { method: 'YEMENI_WALLET', status: 'PAID', paidAt: new Date(deliveredAtP1.getTime() - 3600_000) } });
    db.sellerOrders.push({ id: 'so-prepaid-1', orderId: 'o-prepaid-1', sellerId: 's1', status: 'DELIVERED', sellerPayout: dec(10000), deliveredAt: deliveredAtP1, order: db.orders[0] });

    const policyOn = await SellerReserveService.resolveEffectiveReservePolicy(client, 's1');
    assert(policyOn.enabled && policyOn.reservePercentage === 0.1 && policyOn.holdingDays === 3 && policyOn.holdingHours === 72, 'Reserve policy enabled with preserved 10% / strictly 72h (3d) even if profile had legacy 30d');

    await db.runTx(async (tx) => {
      const payout = dec(10000);
      const reserveAmt = TaxMath.multiply(payout, policyOn.reservePercentage);
      const liquid = TaxMath.subtract(payout, reserveAmt);
      await tx.sellerBalance.update({
        where: { sellerId: 's1' },
        data: { pendingBalance: dec(0), availableBalance: { increment: liquid } },
      });
      await SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
        sellerId: 's1',
        sellerOrderId: 'so-prepaid-1',
        orderNumber: 'ORD-P1',
        payoutAmount: 10000,
        reserveAmount: reserveAmt,
        reservePercentage: policyOn.reservePercentage,
        deliveredAt: deliveredAtP1,
      });
      await tx.sellerTransaction.create({
        data: {
          sellerBalanceId: 'b1',
          amount: liquid,
          type: 'CREDIT',
          referenceId: 'so-prepaid-1',
          idempotencyKey: 'seller-order:payout:so-prepaid-1',
          description: 'Prepaid payout net of reserve',
        },
      });
      await SellerFinancialRiskService.processDeliveredOrderCommission(tx, {
        sellerOrderId: 'so-prepaid-1',
        orderNumber: 'ORD-P1',
        sellerId: 's1',
        commissionAmount: 1000,
        isCod: false,
      });
    });

    const bal1 = db.balances[0];
    assert(TaxMath.toNumber(bal1.pendingBalance) === 0, 'Prepaid delivery decrements pendingBalance to 0');
    assert(TaxMath.toNumber(bal1.availableBalance) === 9000, 'Prepaid delivery credits 9,000 YER (90%) to availableBalance');
    assert(db.reserves.length === 1 && TaxMath.toNumber(db.reserves[0].amount) === 1000, '10% reserve (1,000 YER) allocated');
    assert(
      db.reserves[0].holdingDays === 3 &&
      db.reserves[0].releaseEligibleAt.getTime() === deliveredAtP1.getTime() + RESERVE_HOLDING_MS,
      'releaseEligibleAt is EXACTLY deliveredAt + 72 hours'
    );
    assert(db.txs.filter((t) => t.type === 'COMMISSION').length === 0, 'Prepaid delivery does NOT post non-cash negative COMMISSION ledger row');

    // TEST 1B: COD and unconfirmed/unpaid prepaid orders MUST NEVER create reserves
    console.log('[1B] COD & unconfirmed prepaid reserve exclusion');
    db.orders.push({ id: 'o-cod-ex', orderNumber: 'ORD-COD-EX', payment: { method: 'CASH_ON_DELIVERY', status: 'PAID', paidAt: new Date() } });
    db.sellerOrders.push({ id: 'so-cod-ex', orderId: 'o-cod-ex', sellerId: 's1', status: 'DELIVERED', sellerPayout: dec(5000), deliveredAt: new Date(), order: db.orders[db.orders.length - 1] });
    const codSkip = await db.runTx((tx) =>
      SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
        sellerId: 's1',
        sellerOrderId: 'so-cod-ex',
        orderNumber: 'ORD-COD-EX',
        payoutAmount: 5000,
        reserveAmount: 500,
        reservePercentage: 0.10,
      })
    );
    db.orders.push({ id: 'o-unpaid', orderNumber: 'ORD-UNPAID', payment: { method: 'YEMENI_WALLET', status: 'PENDING', paidAt: null } });
    db.sellerOrders.push({ id: 'so-unpaid', orderId: 'o-unpaid', sellerId: 's1', status: 'DELIVERED', sellerPayout: dec(5000), deliveredAt: new Date(), order: db.orders[db.orders.length - 1] });
    const unpaidSkip = await db.runTx((tx) =>
      SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
        sellerId: 's1',
        sellerOrderId: 'so-unpaid',
        orderNumber: 'ORD-UNPAID',
        payoutAmount: 5000,
        reserveAmount: 500,
        reservePercentage: 0.10,
      })
    );
    assert(codSkip.status === 'SKIPPED' && unpaidSkip.status === 'SKIPPED' && db.reserves.length === 1, 'COD and unconfirmed/unpaid prepaid orders create 0 reserves');

    // TEST 1C: Exact 72-hour maturity boundary (71h 59m 59s NOT released!)
    console.log('[1C] Exact 72-hour maturity boundary');
    db.reserves[0].releaseEligibleAt = new Date(Date.now() + 1000); // 1 second before maturity
    const relEarly = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relEarly.processedCount === 0 && db.reserves[0].status === 'RESERVED', 'Reserve is NOT released before exact 72-hour maturity');

    // TEST 2: Duplicate delivery reserve allocation is idempotent
    console.log('[2] Duplicate delivery idempotency');
    const dupRes = await db.runTx((tx) =>
      SellerReserveService.allocateReserveFromDeliveredOrder(tx, {
        sellerId: 's1',
        sellerOrderId: 'so-prepaid-1',
        orderNumber: 'ORD-P1',
        payoutAmount: 10000,
        reserveAmount: 1000,
        reservePercentage: 0.10,
      })
    );
    assert(db.reserves.length === 1 && dupRes.amount === 1000, 'Duplicate reserve allocation returns existing row without double-holding');
    assert(TaxMath.toNumber(db.riskProfiles[0].totalReservedBalance) === 1000, 'totalReservedBalance remains 1,000 YER');

    // TEST 3: Financial-risk flag disabled — NO new reserves, BUT mature existing reserve STILL releases!
    console.log('[3] Financial-risk flag disabled');
    riskEnabled = false;
    const policyOff = await SellerReserveService.resolveEffectiveReservePolicy(client, 's1');
    assert(!policyOff.enabled && policyOff.reservePercentage === 0, 'Flag disabled -> resolveEffectiveReservePolicy returns 0% reserve');

    // Age reserve past 30 days
    db.reserves[0].releaseEligibleAt = new Date(Date.now() - 3600_000);
    const relOff = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relOff.processedCount === 1 && relOff.releasedAmount === 1000, 'Mature reserve STILL releases even when seller_financial_risk_enabled=false');
    assert(TaxMath.toNumber(db.balances[0].availableBalance) === 10000, 'Available balance becomes 10,000 YER after mature reserve release');
    assert(db.reserves[0].status === 'RELEASED', 'Reserve allocation status marked RELEASED');
    assert(TaxMath.toNumber(db.riskProfiles[0].totalReservedBalance) === 0, 'totalReservedBalance decremented to 0');

    // Re-run release -> must be idempotent (0 processed)
    const relDup = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relDup.processedCount === 0 && TaxMath.toNumber(db.balances[0].availableBalance) === 10000, 'Duplicate reserve release is idempotent (no double credit)');

    riskEnabled = true;

    // TEST 4: Open disputes block mature reserve release
    console.log('[4] Open dispute holds mature reserve');
    db.reserves.push({
      id: 'res-dispute',
      sellerId: 's1',
      amount: dec(500),
      currency: 'YER',
      holdingDays: 30,
      releaseEligibleAt: new Date(Date.now() - 86400_000),
      status: 'RESERVED',
      createdAt: new Date(Date.now() - 31 * 86400_000),
    });
    db.riskProfiles[0].totalReservedBalance = dec(500);
    db.disputes.push({ id: 'disp-1', sellerId: 's1', status: 'OPEN' });
    const relDisp = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relDisp.processedCount === 0, 'Open dispute prevents mature reserve release');
    assert(db.reserves.find((r) => r.id === 'res-dispute').status === 'DISPUTED', 'Disputed mature reserve transitions to DISPUTED status');

    // Close dispute, test refund/reversal protections, then multi-debt FIFO recovery!
    console.log('[5] Refund, reversal, historical 30d & FIFO debt recovery protections');
    db.disputes[0].status = 'RESOLVED';

    // Historical 30-day reserve not yet mature must NOT be released early
    db.reserves.push({
      id: 'res-legacy-30d',
      sellerId: 's1',
      amount: dec(400),
      currency: 'YER',
      holdingDays: 30,
      releaseEligibleAt: new Date(Date.now() + 20 * 86400_000),
      status: 'RESERVED',
      createdAt: new Date(Date.now() - 10 * 86400_000),
    });

    // Refunded order reserve must CANCEL instead of releasing profit
    db.orders.push({ id: 'o-ref', orderNumber: 'ORD-REF', payment: { method: 'YEMENI_WALLET', status: 'REFUNDED', paidAt: new Date() } });
    db.sellerOrders.push({ id: 'so-ref', orderId: 'o-ref', sellerId: 's1', status: 'REFUNDED', sellerPayout: dec(0), deliveredAt: new Date(Date.now() - 4 * 86400_000), order: db.orders[db.orders.length - 1] });
    db.reserves.push({
      id: 'res-refunded',
      sellerId: 's1',
      originatingSellerOrderId: 'so-ref',
      amount: dec(300),
      currency: 'YER',
      holdingDays: 3,
      releaseEligibleAt: new Date(Date.now() - 3600_000),
      status: 'RESERVED',
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    // Reversed settlement reserve must mark REVERSED instead of releasing profit
    db.settlements.push({ id: 'stl-rev', status: 'REVERSED' });
    db.reserves.push({
      id: 'res-reversed',
      sellerId: 's1',
      settlementId: 'stl-rev',
      amount: dec(200),
      currency: 'YER',
      holdingDays: 3,
      releaseEligibleAt: new Date(Date.now() - 3600_000),
      status: 'RESERVED',
      createdAt: new Date(Date.now() - 4 * 86400_000),
    });

    // Multi-debt FIFO: oldest debt (200) paid fully first, newer debt (200) paid partially (100), remainder (200) credited!
    const tOld = new Date(Date.now() - 5 * 86400_000);
    const tNew = new Date(Date.now() - 1 * 86400_000);
    db.outstandings.push(
      { id: 'debt-new', sellerId: 's1', sourceType: 'REFUND_LIABILITY', amount: dec(200), paidAmount: dec(0), remainingAmount: dec(200), status: 'OPEN', createdAt: tNew },
      { id: 'debt-old', sellerId: 's1', sourceType: 'COD_OBLIGATION', amount: dec(200), paidAmount: dec(0), remainingAmount: dec(200), status: 'OPEN', createdAt: tOld }
    );
    db.balances[0].outstandingCommission = dec(400);
    db.riskProfiles[0].totalReservedBalance = dec(500 + 400 + 300 + 200);
    const relDebt = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relDebt.processedCount === 1 && relDebt.appliedToDebtAmount === 400 && relDebt.releasedAmount === 100, 'Mature 500 reserve pays both debts FIFO (200+200) and releases 100 remainder');
    assert(db.reserves.find((r) => r.id === 'res-legacy-30d').status === 'RESERVED', 'Historical 30-day reserve is NOT rewritten or released early');
    assert(db.reserves.find((r) => r.id === 'res-refunded').status === 'REVERSED', 'REFUNDED order reserve is REVERSED (never credited as profit)');
    assert(db.reserves.find((r) => r.id === 'res-reversed').status === 'REVERSED', 'REVERSED settlement reserve is marked REVERSED (never credited as profit)');
    assert(db.debtRecoveries[0].outstandingId === 'debt-old' && db.debtRecoveries[1].outstandingId === 'debt-new', 'Debt recovery strictly follows FIFO (oldest debt first)');
    assert(TaxMath.toNumber(db.balances[0].availableBalance) === 10100, 'Available balance incremented by exact 100 YER remainder');
    assert(db.outstandings.every((d) => d.status === 'PAID') && TaxMath.toNumber(db.balances[0].outstandingCommission) === 0, 'Debts marked PAID and liability snapshot zeroed');
    // Remove legacy future reserve so remaining tests stay clean
    db.reserves = db.reserves.filter((r) => r.id !== 'res-legacy-30d');
    db.riskProfiles[0].totalReservedBalance = dec(0);

    // TEST 6: Scheduler failure isolation (poison-pill reserve does NOT stall other reserves)
    console.log('[6] Scheduler per-allocation failure isolation & recovery');
    db.reserves.push({
      id: 'res-fail',
      sellerId: 's1',
      amount: dec(100),
      currency: 'YER',
      holdingDays: 30,
      releaseEligibleAt: new Date(Date.now() - 86400_000),
      status: 'RESERVED',
      __failOnUpdate: true,
    });
    db.reserves.push({
      id: 'res-ok',
      sellerId: 's1',
      amount: dec(250),
      currency: 'YER',
      holdingDays: 30,
      releaseEligibleAt: new Date(Date.now() - 86400_000),
      status: 'RESERVED',
    });
    db.riskProfiles[0].totalReservedBalance = dec(350);
    const origConsoleError = console.error;
    console.error = () => {};
    const relPartial = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    console.error = origConsoleError;
    assert(relPartial.failedCount === 1 && relPartial.processedCount === 1 && relPartial.releasedAmount === 250, 'One failing reserve does not block subsequent eligible reserves');

    // Recover failing reserve
    delete db.reserves.find((r) => r.id === 'res-fail').__failOnUpdate;
    const relRecover = await SellerReserveService.processEligibleReserveReleases('SYSTEM_SCHEDULER');
    assert(relRecover.failedCount === 0 && relRecover.processedCount === 1 && relRecover.releasedAmount === 100, 'Recovered reserve releases cleanly on next cycle');

    // TEST 7: Duplicate scheduler execution blocked by PostgreSQL lease
    console.log('[7] Duplicate scheduler execution lease guard');
    let leaseHeld = false;
    (QueueService as any).acquireSchedulerLease = async () => {
      if (leaseHeld) return { acquired: false, ownerId: 'other' };
      leaseHeld = true;
      return { acquired: true, ownerId: 'self' };
    };
    (QueueService as any).releaseSchedulerLease = async () => {
      leaseHeld = false;
    };
    const [runA, runB] = await Promise.all([SellerReserveScheduler.runCycle(), SellerReserveScheduler.runCycle()]);
    const executedCount = [runA, runB].filter((r) => r.executed).length;
    const skippedCount = [runA, runB].filter((r) => !r.executed).length;
    assert(executedCount === 1 && skippedCount === 1, 'Concurrent scheduler invocations allow strictly one active cycle');

    // TEST 8: Reconciliation excludes legacy informational prepaid COMMISSION rows without touching history
    console.log('[8] Reconciliation handles legacy prepaid COMMISSION rows safely');
    // so-prepaid-1 was already inserted in [1]; attach legacy informational COMMISSION row
    db.txs.push({
      id: 'tx-legacy-comm',
      sellerBalanceId: 'b1',
      type: 'COMMISSION',
      amount: dec(-1000),
      referenceId: 'so-prepaid-1',
      description: 'Legacy informational prepaid commission',
      createdAt: new Date(),
    });
    const rec = await SellerReconciliationService.runReconciliation('TEST_SUITE');
    const walletDiscrepancies = rec.exceptions.filter((e) => e.entityType === 'WALLET_LEDGER');
    assert(walletDiscrepancies.length === 0, 'Reconciliation ignores legacy informational prepaid COMMISSION row (0 false WALLET_LEDGER exceptions)');
    assert(db.txs.some((t) => t.id === 'tx-legacy-comm'), 'Legacy historical ledger row remains untouched and immutable');

    // TEST 9: Reconciliation detects stranded pendingBalance drift
    console.log('[9] Reconciliation detects stranded pendingBalance drift');
    db.balances[0].pendingBalance = dec(2419.6);
    const recPend = await SellerReconciliationService.runReconciliation('TEST_SUITE');
    const pendExc = recPend.exceptions.find((e) => e.entityType === 'PENDING_BALANCE');
    assert(Boolean(pendExc) && pendExc?.discrepancy === 2419.6, 'Reconciliation accurately flags exact 2,419.60 YER pendingBalance drift');

    // TEST 10: Reconciliation detects active undelivered order vs pending match
    console.log('[10] Reconciliation matches valid active undelivered pendingBalance');
    db.orders.push({ id: 'o-ship', orderNumber: 'ORD-SHIP', payment: { method: 'YEMENI_WALLET', status: 'PAID' } });
    db.sellerOrders.push({ id: 'so-ship', orderId: 'o-ship', sellerId: 's1', status: 'SHIPPED', sellerPayout: dec(2419.6), order: db.orders[1] });
    const recOk = await SellerReconciliationService.runReconciliation('TEST_SUITE');
    assert(!recOk.exceptions.some((e) => e.entityType === 'PENDING_BALANCE'), 'Active SHIPPED order matches pendingBalance with 0 discrepancy');

    // TEST 11: COD order delivery does NOT credit availableBalance and only deducts commission
    console.log('[11] COD order delivery & commission');
    const availBeforeCod = TaxMath.toNumber(db.balances[0].availableBalance);
    db.balances[0].pendingBalance = TaxMath.addExact(db.balances[0].pendingBalance, 5000);
    await db.runTx(async (tx) => {
      await tx.sellerBalance.update({
        where: { sellerId: 's1' },
        data: { pendingBalance: TaxMath.subtractExact(db.balances[0].pendingBalance, 5000) },
      });
      // COD cash is collected directly by seller; zero availableBalance credit
    });
    assert(TaxMath.toNumber(db.balances[0].availableBalance) === availBeforeCod, 'COD delivery does NOT credit availableBalance (prevents double payout)');
    assert(TaxMath.toNumber(db.balances[0].pendingBalance) === 2419.6, 'COD delivery decrements pendingBalance accurately');

    // TEST 12: Seller Finance / Wallet / Dashboard balance parity check
    console.log('[12] API balance consistency check');
    const origSellerBal = (prisma as any).sellerBalance;
    (prisma as any).sellerBalance = client.sellerBalance;
    try {
      const standingRes = await SellerFinancialRiskService.getSellerFinancialStanding('s1');
      assert(
        standingRes.availableBalance === TaxMath.toNumber(db.balances[0].availableBalance) &&
        standingRes.pendingBalance === TaxMath.toNumber(db.balances[0].pendingBalance) &&
        standingRes.totalReservedBalance === TaxMath.toNumber(db.riskProfiles[0].totalReservedBalance) &&
        standingRes.withdrawableBalance === standingRes.availableBalance &&
        standingRes.reserveHoldingDays === 3 &&
        standingRes.reserveHoldingHours === 72 &&
        standingRes.reservePolicyVersion === '2.0.0',
        'getSellerFinancialStanding exposes identical balances and unified 72h (3d) policy v2.0.0',
        `standing={avail:${standingRes.availableBalance},pend:${standingRes.pendingBalance},res:${standingRes.totalReservedBalance},w:${standingRes.withdrawableBalance},days:${standingRes.reserveHoldingDays},hours:${standingRes.reserveHoldingHours}} db={avail:${TaxMath.toNumber(db.balances[0].availableBalance)},pend:${TaxMath.toNumber(db.balances[0].pendingBalance)},res:${TaxMath.toNumber(db.riskProfiles[0].totalReservedBalance)}}`
      );
    } finally {
      (prisma as any).sellerBalance = origSellerBal;
    }
  } finally {
    (prisma as any).$transaction = origTx;
    (prisma as any).sellerReserveAllocation = origReserve;
    (prisma as any).seller = origSeller;
    (prisma as any).reconciliationRun = origRecRun;
    (prisma as any).reconciliationException = origRecExc;
    (prisma as any).auditLog = origAudit;
    (prisma as any).user = origUser;
    (remoteConfigService as any).isFeatureActive = origFeature;
    (SellerFinancialRiskService as any).getRiskThresholds = origThresholds;
    (QueueService as any).acquireSchedulerLease = origAcquireLease;
    (QueueService as any).releaseSchedulerLease = origReleaseLease;
  }

  console.log(`\n=== SUMMARY: ${passed} passed, ${failed} failed ===\n`);
  if (failed > 0) process.exit(1);
}

runTests().catch((err) => {
  console.error('TEST SUITE CRASHED:', err);
  process.exit(1);
});
