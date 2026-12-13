import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { verifyPrivateStorageAccessSignature } from '../src/utils/storage-signer.util';
import { isStoredObjectMatch } from '../src/utils/storage-access.util';

function run() {
  const adminRoutesSource = fs.readFileSync(
    path.resolve(__dirname, '../src/modules/admin/admin.routes.ts'),
    'utf8'
  );
  const storageRoutesSource = fs.readFileSync(
    path.resolve(__dirname, '../src/modules/storage/storage.routes.ts'),
    'utf8'
  );

  // 1. Admin wallet-transfers, deposits, withdrawals, orders, and transaction detail endpoints sign private proof/receipt URLs
  assert.match(adminRoutesSource, /function signAdminStorageUrl\(/);
  assert.match(adminRoutesSource, /handleGetWalletTransfers[\s\S]*?walletReceiptUrl:\s*signedReceiptUrl/);
  assert.match(adminRoutesSource, /router\.get\('\/deposits'[\s\S]*?proofImageUrl:\s*signAdminStorageUrl\(req,\s*d\.proofImageUrl\)/);
  assert.match(adminRoutesSource, /router\.get\('\/withdrawals'[\s\S]*?proofImageUrl:\s*signAdminStorageUrl\(req,\s*w\.proofImageUrl\)/);
  assert.match(adminRoutesSource, /router\.get\('\/customer-withdrawals'[\s\S]*?proofImageUrl:\s*signAdminStorageUrl\(req,\s*w\.proofImageUrl\)/);

  // 2. /finance/transactions/:id supports Payment and PaymentTransaction records in addition to WalletDeposit/Withdrawal
  assert.match(adminRoutesSource, /prisma\.payment\.findUnique/);
  assert.match(adminRoutesSource, /prisma\.paymentTransaction\.findUnique/);
  assert.match(adminRoutesSource, /category:\s*'CHECKOUT_PAYMENT'/);

  // 3. Legacy refund-evidence/ checkout receipts match Payment.walletReceiptUrl for finance/orders admins
  assert.match(
    storageRoutesSource,
    /hasAdminPrivateStoragePermission\(await AdminRbacService\.getUserPermissions\(user\.userId\), key\)/
  );
  assert.match(storageRoutesSource, /key\.startsWith\('refund-evidence\/'\)[\s\S]*?walletReceiptUrl/);
  assert.strictEqual(
    isStoredObjectMatch(
      'https://souqnaa.onrender.com/api/v1/storage/file/refund-evidence/receipt-123.jpg',
      'refund-evidence/receipt-123.jpg'
    ),
    true
  );

  // 4. Smoke-verify signature checker for storage-signer
  const invalidCheck = verifyPrivateStorageAccessSignature({
    key: 'customer-deposits/slip.jpg',
    uid: 'admin-1',
    exp: Math.floor(Date.now() / 1000) - 10,
    sig: '0'.repeat(64),
  });
  assert.strictEqual(invalidCheck.valid, false);

  console.log('✓ All checkout-receipt-admin-access tests passed (4/4).');
}

run();
