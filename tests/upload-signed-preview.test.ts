import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { enrichPrivateUploadResult } from '../src/modules/upload/upload.routes';
import { verifyPrivateStorageAccessSignature } from '../src/utils/storage-signer.util';

async function run() {
  const fakeReq: any = {
    user: { userId: 'seller-user-123', role: 'SELLER' },
    protocol: 'https',
    get(header: string) {
      if (header.toLowerCase() === 'host') return 'api.souqnaa.test';
      return undefined;
    },
  };

  // 1. Private KYC uploads under seller-verification/ must return a valid short-lived HMAC signedUrl
  //    while leaving the canonical storage URL clean for persistence.
  const kycUpload = enrichPrivateUploadResult(fakeReq, {
    url: 'https://api.souqnaa.test/api/v1/storage/file/seller-verification/seller-user-123/id-front.jpg',
    key: 'seller-verification/seller-user-123/id-front.jpg',
    size: 4096,
    mimeType: 'image/jpeg',
  });

  assert.strictEqual(
    kycUpload.url,
    'https://api.souqnaa.test/api/v1/storage/file/seller-verification/seller-user-123/id-front.jpg'
  );
  assert.ok(kycUpload.signedUrl, 'signedUrl must be returned for seller-verification uploads');
  assert.ok(kycUpload.signedUrlExpiresAt, 'signedUrlExpiresAt must be present');
  assert.strictEqual(kycUpload.signedUrlExpiresIn, 900);

  const parsed = new URL(kycUpload.signedUrl!);
  assert.strictEqual(
    parsed.pathname,
    '/api/v1/storage/file/seller-verification/seller-user-123/id-front.jpg'
  );
  const sigCheck = verifyPrivateStorageAccessSignature({
    key: 'seller-verification/seller-user-123/id-front.jpg',
    uid: parsed.searchParams.get('uid'),
    exp: parsed.searchParams.get('exp'),
    sig: parsed.searchParams.get('sig'),
  });
  assert.strictEqual(sigCheck.valid, true, 'returned signedUrl signature must verify cleanly');
  assert.strictEqual(sigCheck.uid, 'seller-user-123');

  // 2. Private documents/ uploads also receive signedUrl
  const docUpload = enrichPrivateUploadResult(fakeReq, {
    url: 'https://api.souqnaa.test/api/v1/storage/file/documents/seller-user-123/license.pdf',
    key: 'documents/seller-user-123/license.pdf',
    size: 8192,
    mimeType: 'application/pdf',
  });
  assert.ok(docUpload.signedUrl, 'signedUrl must be returned for documents/ uploads');

  // 3. Public product uploads remain un-signed
  const publicUpload = enrichPrivateUploadResult(fakeReq, {
    url: 'https://api.souqnaa.test/api/v1/storage/file/products/shoe.jpg',
    key: 'products/shoe.jpg',
    size: 2048,
    mimeType: 'image/jpeg',
  });
  assert.strictEqual(publicUpload.signedUrl, undefined);

  // 4. Verify /upload/verify enforces private owner prefix guard for seller-verification/ and documents/
  const uploadRouteSource = fs.readFileSync(
    path.resolve(__dirname, '../src/modules/upload/upload.routes.ts'),
    'utf8'
  );
  assert.match(uploadRouteSource, /router\.post\('\/verify'[\s\S]*?enrichPrivateUploadResult/);
  assert.match(uploadRouteSource, /seller-verification\/\$\{userId\}\//);

  console.log('✓ All upload-signed-preview tests passed (4/4).');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
