/**
 * SOUQNAA Marketplace — Single Authoritative Seller Reserve Policy Constants & Helpers
 *
 * Mandatory Business Rules (Policy v2.0.0):
 * 1. Only prepaid orders with confirmed successful payment are eligible for reserve allocation.
 * 2. COD orders must never create seller reserve allocations.
 * 3. Reserve holding period is strictly 72 hours (3 days) from qualifying order delivery.
 * 4. releaseEligibleAt = qualifying deliveredAt + 72 hours.
 * 5. Historical reserve allocations are NEVER rewritten or released early.
 */

export const RESERVE_POLICY_VERSION = '2.0.0';
export const RESERVE_HOLDING_HOURS = 72;
export const RESERVE_HOLDING_DAYS = 3; // Exactly 72 hours
export const RESERVE_HOLDING_MS = RESERVE_HOLDING_HOURS * 60 * 60 * 1000;

export const ELIGIBLE_RESERVE_PAYMENT_STATUSES = new Set(['PAID', 'PARTIALLY_REFUNDED']);
export const ACTIVE_REFUND_HOLD_STATUSES = [
  'SUBMITTED',
  'UNDER_SELLER_REVIEW',
  'SELLER_ACCEPTED',
  'CUSTOMER_DISPUTED',
  'ADMIN_REVIEW',
  'ADMIN_APPROVED',
  'REFUND_PENDING',
  'REFUND_PROCESSING',
  'REQUESTED',
  'SELLER_REVIEW',
  'APPROVED',
] as const;

export interface ReservePaymentSnapshot {
  method?: string | null;
  status?: string | null;
  paidAt?: Date | string | null;
}

/**
 * Returns true ONLY for prepaid orders with confirmed successful payment.
 * COD orders, missing payments, unpaid/pending/failed payments, and fully refunded
 * payments are strictly ineligible for seller reserve allocation.
 */
export function isOrderEligibleForReserve(payment?: ReservePaymentSnapshot | null): boolean {
  if (!payment) return false;
  if (!payment.method || payment.method === 'CASH_ON_DELIVERY') return false;
  if (!payment.paidAt) return false;
  if (!payment.status || !ELIGIBLE_RESERVE_PAYMENT_STATUSES.has(String(payment.status))) {
    return false;
  }
  return true;
}

/**
 * Calculates the authoritative maturity timestamp as qualifyingDeliveredAt + 72 hours.
 */
export function calculateReleaseEligibleAt(qualifyingDeliveredAt: Date): Date {
  if (!(qualifyingDeliveredAt instanceof Date) || !Number.isFinite(qualifyingDeliveredAt.getTime())) {
    throw new Error('Invalid qualifying delivery timestamp for reserve maturity calculation');
  }
  return new Date(qualifyingDeliveredAt.getTime() + RESERVE_HOLDING_MS);
}

/**
 * Formats holding percentage cleanly for Arabic descriptions (e.g. 0.1 -> "10", 0.075 -> "7.5").
 */
export function formatReservePercentLabel(reservePercentage: number): string {
  const pct = Math.round(reservePercentage * 10000) / 100;
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(2).replace(/\.?0+$/, '');
}

/**
 * Formats reserve holding duration accurately for both new 72h allocations
 * and historical multi-day allocations without mislabeling legacy records.
 */
export function formatReserveDurationAr(holdingDays: number, holdingHours?: number | null): string {
  if (holdingHours === RESERVE_HOLDING_HOURS || holdingDays === RESERVE_HOLDING_DAYS) {
    return `${RESERVE_HOLDING_HOURS} ساعة (${RESERVE_HOLDING_DAYS} أيام)`;
  }
  return `${holdingDays} يوماً`;
}
