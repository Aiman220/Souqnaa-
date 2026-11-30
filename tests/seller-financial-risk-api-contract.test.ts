import assert from 'assert';
import fs from 'fs';
import path from 'path';
import router from '../src/modules/admin/seller-financial-risk.routes';

async function main(): Promise<void> {
  const routeLayer = (router as any).stack.find(
    (layer: any) => layer.route?.path === '/sellers/:sellerId/adjust-reserve'
  );
  assert(routeLayer, 'admin reserve adjustment route must be registered');
  assert.strictEqual(routeLayer.route.methods.post, true, 'admin reserve adjustment must use POST');

  const routeSource = fs.readFileSync(
    path.resolve(__dirname, '../src/modules/admin/seller-financial-risk.routes.ts'),
    'utf8'
  );
  const datasourceSource = fs.readFileSync(
    path.resolve(__dirname, '../../apps/admin/lib/app/admin_remote_datasource.dart'),
    'utf8'
  );
  const appSource = fs.readFileSync(path.resolve(__dirname, '../src/app.ts'), 'utf8');

  assert(routeSource.includes("const { allocationId, action, extendDays, reservePercentage, reason } = req.body"));
  assert(datasourceSource.includes("'/api/v1/admin/financial-risk/sellers/$sellerId/adjust-reserve'"));
  assert(datasourceSource.includes("'reservePercentage': reservePercentage"));
  assert(datasourceSource.includes("'reason': reason"));
  assert(appSource.includes('app.use(`${p}/admin/financial-risk`, sellerFinancialRiskAdminRoutes)'));

  // Exercise the registered handler's validation path without reaching the DB.
  const handler = routeLayer.route.stack[routeLayer.route.stack.length - 1].handle;
  let forwardedError: any;
  await handler(
    {
      params: { sellerId: 'contract-seller' },
      body: { allocationId: 'contract-allocation', action: 'OFFSET_DEBT', reason: 'contract validation' },
      user: { userId: 'contract-admin' },
    },
    { json: () => assert.fail('unsupported reserve action must not produce success') },
    (error: any) => { forwardedError = error; }
  );
  assert.strictEqual(forwardedError?.statusCode, 400);
  assert.strictEqual(forwardedError?.code, 'INVALID_RESERVE_ACTION');

  console.log('Seller reserve API registration and Flutter contract checks passed (9 assertions).');
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
