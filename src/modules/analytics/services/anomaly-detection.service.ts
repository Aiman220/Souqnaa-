import { DateRange, AnomalyReport, AlertSeverity } from '../types/analytics.types';
import { Prisma } from '@prisma/client';
import { serializeMoney } from '../../../utils/exact-money.util';

type AnalyticsMetricValue = number | string | Prisma.Decimal;

function exactMetric(value: AnalyticsMetricValue | undefined): Prisma.Decimal {
  if (value instanceof Prisma.Decimal) return value.isFinite() ? value : new Prisma.Decimal(0);
  if (typeof value === 'number') {
    return Number.isFinite(value) ? new Prisma.Decimal(value.toString()) : new Prisma.Decimal(0);
  }
  if (typeof value === 'string' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value.trim())) {
    const parsed = new Prisma.Decimal(value.trim());
    return parsed.isFinite() ? parsed : new Prisma.Decimal(0);
  }
  return new Prisma.Decimal(0);
}

function exactPercentageChange(current: Prisma.Decimal, previous: Prisma.Decimal): Prisma.Decimal {
  if (previous.isZero()) {
    return current.gt(0) ? new Prisma.Decimal(100) : current.lt(0) ? new Prisma.Decimal(-100) : new Prisma.Decimal(0);
  }
  return current.minus(previous).div(previous.abs()).mul(100);
}

function exactRate(numerator: number, denominator: number): Prisma.Decimal {
  return new Prisma.Decimal(numerator).div(denominator).mul(100);
}

export class AnomalyDetectionService {
  /**
   * Evaluates key business metrics for statistical spikes or drops beyond normal bounds.
   * Does NOT make fraud accusations; raises ANOMALY_DETECTED with factual metric comparisons.
   */
  public static detectAnomalies(
    currentMetrics: Record<string, AnalyticsMetricValue>,
    previousMetrics: Record<string, AnalyticsMetricValue>,
    range: DateRange
  ): AnomalyReport[] {
    const anomalies: AnomalyReport[] = [];

    // 1. Sales Drop Anomaly (> 40% drop with meaningful baseline)
    const curSales = exactMetric(currentMetrics.grossSales);
    const prevSales = exactMetric(previousMetrics.grossSales);
    if (prevSales.gt(5000)) {
      const salesChange = exactPercentageChange(curSales, prevSales);
      const salesChangeRounded = salesChange.toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP);
      if (salesChange.lte(-40)) {
        anomalies.push({
          id: `anomaly-sales-drop-${Date.now()}`,
          alertType: 'SALES_DROP',
          metric: 'grossSales',
          severity: salesChange.lte(-60) ? 'HIGH' : 'MEDIUM',
          threshold: -40,
          observedValue: curSales.toNumber(),
          comparisonValue: prevSales.toNumber(),
          observedValueExact: serializeMoney(curSales, 'YER'),
          comparisonValueExact: serializeMoney(prevSales, 'YER'),
          valueType: 'MONEY',
          currency: 'YER',
          differencePercentage: salesChangeRounded.toNumber(),
          differencePercentageExact: salesChangeRounded.toFixed(2),
          titleAr: 'تراجع حاد غير معتاد في حجم المبيعات',
          titleEn: 'Sharp Unscheduled Drop in Gross Sales',
          explanationAr: `انخفضت المبيعات بنسبة ${salesChangeRounded.toFixed(2)}% مقارنة بالفترة السابقة (${serializeMoney(curSales, 'YER')} ر.ي مقابل ${serializeMoney(prevSales, 'YER')} ر.ي).`,
          explanationEn: `Sales dropped by ${salesChangeRounded.toFixed(2)}% compared to previous period (${serializeMoney(curSales, 'YER')} YER vs ${serializeMoney(prevSales, 'YER')} YER).`,
          detectedAt: new Date().toISOString(),
          status: 'NEW',
        });
      }
    }

    // 2. Cancellation Spike Anomaly (> 25% cancellation rate when orders >= 5)
    const curOrders = Number(currentMetrics.totalOrders) || 0;
    const curCancelled = Number(currentMetrics.cancelledOrders) || 0;
    if (curOrders >= 5) {
      const cancelRate = exactRate(curCancelled, curOrders);
      if (cancelRate.gte(25)) {
        const cancelRateRounded = cancelRate.toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
        const baseline = new Prisma.Decimal(10);
        const difference = cancelRate.minus(baseline).toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
        anomalies.push({
          id: `anomaly-cancel-spike-${Date.now()}`,
          alertType: 'CANCELLATION_SPIKE',
          metric: 'cancellationRate',
          severity: cancelRate.gte(40) ? 'CRITICAL' : 'HIGH',
          threshold: 25,
          observedValue: cancelRateRounded.toNumber(),
          comparisonValue: 10,
          observedValueExact: cancelRateRounded.toFixed(1),
          comparisonValueExact: '10.0',
          valueType: 'PERCENTAGE',
          differencePercentage: difference.toNumber(),
          differencePercentageExact: difference.toFixed(1),
          titleAr: 'ارتفاع استثنائي في نسبة إلغاء الطلبات',
          titleEn: 'Exceptional Spike in Order Cancellation Rate',
          explanationAr: `بلغت نسبة الإلغاء ${cancelRateRounded.toFixed(1)}% (${curCancelled} من أصل ${curOrders} طلب). يرجى فحص أسباب الإلغاء أو المخزون.`,
          explanationEn: `Order cancellation rate reached ${cancelRateRounded.toFixed(1)}% (${curCancelled} out of ${curOrders} orders).`,
          detectedAt: new Date().toISOString(),
          status: 'NEW',
        });
      }
    }

    // 3. Refund Spike Anomaly
    const curRefunded = Number(currentMetrics.refundedOrders) || 0;
    if (curOrders >= 5) {
      const refundRate = exactRate(curRefunded, curOrders);
      if (refundRate.gte(15)) {
        const refundRateRounded = refundRate.toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
        const baseline = new Prisma.Decimal(5);
        const difference = refundRate.minus(baseline).toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
        anomalies.push({
          id: `anomaly-refund-spike-${Date.now()}`,
          alertType: 'REFUND_SPIKE',
          metric: 'refundRate',
          severity: refundRate.gte(30) ? 'CRITICAL' : 'HIGH',
          threshold: 15,
          observedValue: refundRateRounded.toNumber(),
          comparisonValue: 5,
          observedValueExact: refundRateRounded.toFixed(1),
          comparisonValueExact: '5.0',
          valueType: 'PERCENTAGE',
          differencePercentage: difference.toNumber(),
          differencePercentageExact: difference.toFixed(1),
          titleAr: 'ارتفاع غير طبيعي في معدل الاسترجاع والنزاعات',
          titleEn: 'Unusual Spike in Return and Refund Rate',
          explanationAr: `سجلت طلبات الاسترجاع ${refundRateRounded.toFixed(1)}% من إجمالي الطلبات. يلزم فحص جودة الشحنات.`,
          explanationEn: `Refunded orders reached ${refundRateRounded.toFixed(1)}% of total orders. Quality inspection recommended.`,
          detectedAt: new Date().toISOString(),
          status: 'NEW',
        });
      }
    }

    // 4. Sales Sudden Positive Spike (> 150% spike with baseline)
    if (prevSales.gt(3000) && curSales.gt(prevSales.mul('2.5'))) {
      const spikePctExact = curSales.minus(prevSales).div(prevSales).mul(100)
        .toDecimalPlaces(1, Prisma.Decimal.ROUND_HALF_UP);
      anomalies.push({
        id: `anomaly-sales-spike-${Date.now()}`,
        alertType: 'ANOMALY_DETECTED',
        metric: 'grossSales',
        severity: 'LOW',
        threshold: 150,
        observedValue: curSales.toNumber(),
        comparisonValue: prevSales.toNumber(),
        observedValueExact: serializeMoney(curSales, 'YER'),
        comparisonValueExact: serializeMoney(prevSales, 'YER'),
        valueType: 'MONEY',
        currency: 'YER',
        differencePercentage: spikePctExact.toNumber(),
        differencePercentageExact: spikePctExact.toFixed(1),
        titleAr: 'قفزة مبيعات إيجابية سريعة (Spike)',
        titleEn: 'Rapid Positive Sales Spike Detected',
        explanationAr: `سجلت المبيعات ارتفاعاً سريعاً بنسبة +${spikePctExact.toFixed(1)}%. تأكد من توفر المخزون الكافي لتلبية الطلب.`,
        explanationEn: `Sales increased dramatically by +${spikePctExact.toFixed(1)}%. Ensure inventory sufficiency.`,
        detectedAt: new Date().toISOString(),
        status: 'NEW',
      });
    }

    return anomalies;
  }
}
