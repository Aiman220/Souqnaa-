import {
  buildCampaignNotificationContent,
  campaignNotificationDeepLink,
  normalizeSellerNotificationTargeting,
} from '../src/modules/promotions/services/campaign-notification.service';

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`FAIL: ${message}`);
  console.log(`PASS: ${message}`);
}

const targeting = normalizeSellerNotificationTargeting({
  sellerIds: ['seller-1', 'seller-1', 'seller-2'],
  categoryIds: ['category-1'],
  cityIds: ['city-1'],
  governorateIds: ['gov-1'],
});
assert(targeting.sellerIds?.length === 2, 'target IDs are normalized and deduplicated');
assert(targeting.categoryIds?.[0] === 'category-1', 'category targeting is retained');
assert(targeting.cityIds?.[0] === 'city-1' && targeting.governorateIds?.[0] === 'gov-1', 'location targeting is retained');

let rejectsUnknownFilter = false;
try { normalizeSellerNotificationTargeting({ email: ['private@example.test'] }); } catch { rejectsUnknownFilter = true; }
assert(rejectsUnknownFilter, 'unknown recipient filters are rejected');
let rejectsOversizedFilter = false;
try { normalizeSellerNotificationTargeting({ sellerIds: Array.from({ length: 501 }, (_, i) => `s${i}`) }); } catch { rejectsOversizedFilter = true; }
assert(rejectsOversizedFilter, 'oversized recipient filters are rejected');

const campaign = buildCampaignNotificationContent({ entityType: 'CAMPAIGN', campaign: { nameAr: 'حملة الصيف', nameEn: 'Summer Campaign' } }, 'CAMPAIGN_PUBLISHED');
assert(campaign.titleAr === 'حملة جديدة متاحة!' && campaign.bodyAr.includes('حملة الصيف'), 'campaign notification has localized Arabic copy');
assert(campaign.titleEn === 'New Campaign Available!' && campaign.bodyEn.includes('Summer Campaign'), 'campaign notification has localized English copy');
const flash = buildCampaignNotificationContent({ entityType: 'FLASH_SALE', flashSaleCampaign: { name: 'Weekend Sale' } }, 'CAMPAIGN_PUBLISHED');
assert(flash.titleEn === 'New Flash Sale!' && flash.titleAr === 'تخفيضات سريعة جديدة!', 'flash sale notification has localized copy');
const cancelled = buildCampaignNotificationContent({ entityType: 'CAMPAIGN', campaign: { name: 'Summer Campaign' } }, 'CAMPAIGN_CANCELLED');
assert(cancelled.titleEn === 'Campaign Cancelled' && cancelled.titleAr === 'تم إلغاء الحملة', 'cancellation notification is localized');

assert(campaignNotificationDeepLink('CAMPAIGN', 'campaign-1') === 'souqnaa-seller://seller/marketing/campaigns/campaign-1', 'campaign deep link opens campaign details');
assert(campaignNotificationDeepLink('FLASH_SALE', 'flash-1') === 'souqnaa-seller://seller/marketing/flash-sales/flash-1', 'flash sale deep link opens flash sale details');
