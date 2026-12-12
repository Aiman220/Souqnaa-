import { AdminRbacService } from '../../admin/admin-rbac.service';
import { NotificationEventFactory } from '../events/domain-events';
import { NotificationCategory, NotificationPriority } from '../notification.types';
import { notificationDispatcher } from './notification-dispatcher';
import { notificationPreferenceService } from './notification-preference.service';

export type AdminWorkflowModule =
  | 'STORE_VERIFICATION'
  | 'CUSTOMER_WITHDRAWALS'
  | 'SELLER_WITHDRAWALS'
  | 'CUSTOMER_DEPOSITS'
  | 'SELLER_DEPOSITS'
  | 'DISPUTES';

export const ADMIN_WORKFLOW_MODULES: readonly AdminWorkflowModule[] = [
  'STORE_VERIFICATION',
  'CUSTOMER_WITHDRAWALS',
  'SELLER_WITHDRAWALS',
  'CUSTOMER_DEPOSITS',
  'SELLER_DEPOSITS',
  'DISPUTES',
];

export function summarizeAdminWorkflowNotifications(
  rows: Array<{ data: string | null }>,
): Record<AdminWorkflowModule, number> {
  const counts = Object.fromEntries(
    ADMIN_WORKFLOW_MODULES.map((module) => [module, 0]),
  ) as Record<AdminWorkflowModule, number>;
  for (const row of rows) {
    if (!row.data) continue;
    try {
      const module = JSON.parse(row.data)?.module;
      if (
        typeof module === 'string' &&
        Object.prototype.hasOwnProperty.call(counts, module)
      ) {
        counts[module as AdminWorkflowModule] += 1;
      }
    } catch (_) {}
  }
  return counts;
}

export interface AdminWorkflowNotificationInput {
  module: AdminWorkflowModule;
  eventType: string;
  entityId: string;
  idempotencyKey: string;
  requiredPermission: string;
  category: NotificationCategory;
  titleAr: string;
  titleEn: string;
  messageAr: string;
  messageEn: string;
  deepLink: string;
  subjectId?: string;
  subjectType?: 'CUSTOMER' | 'SELLER';
  subjectName?: string;
}

function buildWorkflowData(input: AdminWorkflowNotificationInput) {
  return {
    module: input.module,
    eventType: input.eventType,
    entityId: input.entityId,
    relatedRecordId: input.entityId,
    subjectId: input.subjectId,
    subjectType: input.subjectType,
    subjectName: input.subjectName,
    createdAt: new Date().toISOString(),
    deepLink: input.deepLink,
  };
}

export function buildWorkflowAdminEvent(input: AdminWorkflowNotificationInput, recipientId: string) {
  const event = NotificationEventFactory.adminAlertEvent({
    eventType: `ADMIN_WORKFLOW_${input.module}_${input.eventType}`,
    recipientId,
    titleAr: input.titleAr,
    titleEn: input.titleEn,
    messageAr: input.messageAr,
    messageEn: input.messageEn,
    priority: NotificationPriority.HIGH,
    referenceId: input.entityId,
    idempotencyKey: input.idempotencyKey,
    deepLink: input.deepLink,
    requiredPermission: input.requiredPermission,
    data: {
      ...buildWorkflowData(input),
      category: input.category,
    },
  });
  event.data = { ...event.data, ...buildWorkflowData(input), category: input.category };
  return event;
}

/** Queue recipient notifications within the same transaction as a workflow change. */
export async function enqueueAdminWorkflowEventInTransaction(
  tx: any,
  input: AdminWorkflowNotificationInput,
): Promise<string[]> {
  const adminIds = await AdminRbacService.getAdminUserIdsWithPermission(input.requiredPermission);
  const notificationIds: string[] = [];
  for (const adminId of adminIds) {
    const preferences = await notificationPreferenceService.getAdminPreferences(adminId);
    const mutedUntil = preferences.mutedUntil ? new Date(preferences.mutedUntil) : null;
    if (mutedUntil && mutedUntil > new Date()) continue;
    if (
      preferences.subscribedCategories?.length &&
      !preferences.subscribedCategories.includes(input.category) &&
      !preferences.subscribedCategories.includes('ALL') &&
      !preferences.subscribedCategories.includes(NotificationCategory.ADMIN)
    ) {
      continue;
    }
    const queued = await notificationDispatcher.enqueueInTransaction(
      tx,
      buildWorkflowAdminEvent(input, adminId),
    );
    if (queued.notificationId && !queued.deduplicated) {
      notificationIds.push(queued.notificationId);
    }
  }
  return notificationIds;
}

/** Deliver durable outbox rows only after the owning business transaction commits. */
export async function deliverQueuedAdminWorkflowNotifications(
  notificationIds: string[],
): Promise<void> {
  await Promise.allSettled(
    notificationIds.map((id) => notificationDispatcher.processQueuedNotificationWithResult(id)),
  );
}

