import assert from 'node:assert/strict';
import test from 'node:test';
import { AnomalyDetectionService } from '../src/modules/analytics/services/anomaly-detection.service';
import { serializeFinancialPayload } from '../src/utils/exact-money-response.util';
import { ComparisonService } from '../src/modules/analytics/services/comparison.service';

const range = ComparisonService.resolveDateRange('30d');

test('sales anomaly API keeps exact YER values and identifies their unit', () => {
  const [alert] = AnomalyDetectionService.detectAnomalies(
    { grossSales: '2000.10', totalOrders: 10, cancelledOrders: 0 },
    { grossSales: '15000.99', totalOrders: 50, cancelledOrders: 0 },
    range
  );

  assert.equal(alert.alertType, 'SALES_DROP');
  assert.equal(alert.valueType, 'MONEY');
  assert.equal(alert.currency, 'YER');
  assert.equal(alert.observedValueExact, '2000.10');
  assert.equal(alert.comparisonValueExact, '15000.99');

  const apiData = serializeFinancialPayload(alert);
  assert.equal(apiData.observedValueExact, '2000.10');
  assert.equal(apiData.comparisonValueExact, '15000.99');
  assert.equal(apiData.currency, 'YER');
});

test('rate anomaly API remains a percentage without currency interpretation', () => {
  const alerts = AnomalyDetectionService.detectAnomalies(
    { grossSales: '0.00', totalOrders: 10, cancelledOrders: 4, refundedOrders: 2 },
    { grossSales: '0.00', totalOrders: 10, cancelledOrders: 1, refundedOrders: 1 },
    range
  );
  const cancellation = alerts.find((alert) => alert.alertType === 'CANCELLATION_SPIKE');
  const refund = alerts.find((alert) => alert.alertType === 'REFUND_SPIKE');

  assert.equal(cancellation?.valueType, 'PERCENTAGE');
  assert.equal(cancellation?.currency, undefined);
  assert.equal(cancellation?.observedValueExact, '40.0');
  assert.equal(cancellation?.comparisonValueExact, '10.0');
  assert.equal(refund?.valueType, 'PERCENTAGE');
  assert.equal(refund?.currency, undefined);
  assert.equal(refund?.observedValueExact, '20.0');
  assert.equal(refund?.comparisonValueExact, '5.0');
});

test('sales spike values retain exact YER strings', () => {
  const alerts = AnomalyDetectionService.detectAnomalies(
    { grossSales: '10001.10', totalOrders: 0, cancelledOrders: 0 },
    { grossSales: '4000.10', totalOrders: 0, cancelledOrders: 0 },
    range
  );
  const spike = alerts.find((alert) => alert.alertType === 'ANOMALY_DETECTED');

  assert.equal(spike?.valueType, 'MONEY');
  assert.equal(spike?.currency, 'YER');
  assert.equal(spike?.observedValueExact, '10001.10');
  assert.equal(spike?.comparisonValueExact, '4000.10');
});
