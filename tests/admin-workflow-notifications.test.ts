import { strict as assert } from 'node:assert';
import {
  ADMIN_WORKFLOW_MODULES,
  buildWorkflowAdminEvent,
  summarizeAdminWorkflowNotifications,
} from '../src/modules/notifications/services/admin-workflow-notification.service';
import { NotificationCategory } from '../src/modules/notifications/notification.types';

function testUnreadSummaryIsPerModuleAndIgnoresMalformedPayloads() {
  const summary = summarizeAdminWorkflowNotifications([
    { data: JSON.stringify({ module: 'STORE_VERIFICATION' }) },
    { data: JSON.stringify({ module: 'STORE_VERIFICATION' }) },
    { data: JSON.stringify({ module: 'CUSTOMER_WITHDRAWALS' }) },
    { data: JSON.stringify({ module: 'DISPUTES' }) },
    { data: JSON.stringify({ module: 'UNKNOWN_MODULE' }) },
    { data: '{not-json' },
    { data: null },
  ]);

  assert.deepEqual(Object.keys(summary), [...ADMIN_WORKFLOW_MODULES]);
  assert.equal(summary.STORE_VERIFICATION, 2);
  assert.equal(summary.CUSTOMER_WITHDRAWALS, 1);
  assert.equal(summary.SELLER_WITHDRAWALS, 0);
  assert.equal(summary.CUSTOMER_DEPOSITS, 0);
  assert.equal(summary.SELLER_DEPOSITS, 0);
  assert.equal(summary.DISPUTES, 1);
}

function testWorkflowEventIsStableAndContainsOnlySafeRecordMetadata() {
  const event = buildWorkflowAdminEvent(
    {
      module: 'SELLER_DEPOSITS',
      eventType: 'PROOF_SUBMITTED',
      entityId: 'deposit-42',
      idempotencyKey: 'seller-deposit:deposit-42:proof:2',
      requiredPermission: 'finance:payments',
      category: NotificationCategory.PAYMENT,
      titleAr: 'وصل إثبات إيداع جديد',
      titleEn: 'New deposit proof received',
      messageAr: 'أرسل المتجر إثبات الإيداع',
      messageEn: 'The store submitted a deposit proof',
      deepLink: '/admin/finance?tab=deposits&recordId=deposit-42',
      subjectId: 'seller-9',
      subjectType: 'SELLER',
      subjectName: 'متجر صنعاء',
    },
    'admin-3',
  );

  assert.equal(event.recipientId, 'admin-3');
  assert.equal(event.eventType, 'ADMIN_WORKFLOW_SELLER_DEPOSITS_PROOF_SUBMITTED');
  assert.equal(event.idempotencyKey, 'seller-deposit:deposit-42:proof:2');
  assert.equal(event.requiredPermission, 'finance:payments');
  assert.equal(event.deepLink, '/admin/finance?tab=deposits&recordId=deposit-42');
  assert.equal(event.data?.module, 'SELLER_DEPOSITS');
  assert.equal(event.data?.entityId, 'deposit-42');
  assert.equal(event.data?.subjectId, 'seller-9');
  assert.equal(event.data?.subjectName, 'متجر صنعاء');
  assert.equal(event.data?.proofImageUrl, undefined);
  assert.equal(event.data?.accountNumber, undefined);
  assert.equal(event.data?.paymentDetails, undefined);
}

testUnreadSummaryIsPerModuleAndIgnoresMalformedPayloads();
testWorkflowEventIsStableAndContainsOnlySafeRecordMetadata();
console.log('Admin workflow notification tests passed.');
