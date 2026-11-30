import assert from 'node:assert/strict';
import { SellerFinancialRiskService } from '../src/modules/commission/seller-financial-risk.service';
import { SellerReserveService } from '../src/modules/commission/seller-reserve.service';

// Database-free policy checks. Integration and concurrency behavior require an isolated test database.
assert.equal(SellerFinancialRiskService.evaluateHysteresis('RESTRICTED', 4000), 'RESTRICTED');
assert.equal(SellerFinancialRiskService.evaluateHysteresis('RESTRICTED', 3999), 'NORMAL');
assert.equal(SellerFinancialRiskService.evaluateHysteresis('NORMAL', 5000), 'WARNING');
assert.equal(SellerFinancialRiskService.evaluateHysteresis('NORMAL', 9999), 'RESTRICTED');
assert.equal(SellerFinancialRiskService.evaluateHysteresis('NORMAL', 10000), 'CRITICAL');

assert.equal(SellerReserveService.calculateRequiredReserve(10000, 0.05), 500);
assert.equal(SellerReserveService.calculateRequiredReserve(10000, 0.10), 1000);
assert.equal(SellerReserveService.calculateRequiredReserve(10000, 0.30), 3000);

console.log('Seller financial risk policy checks passed (8 assertions).');
