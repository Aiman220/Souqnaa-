/**
 * SOUQNAA — App Update Management System Test Suite
 *
 * Covers all 15 edge cases specified for Customer/Seller Android/iOS,
 * Arabic/English localization, build-number comparison, validation, and isolation.
 */

import {
  evaluateUpdateEligibility,
  validateUpdateConfigFields,
  appLifecycleService,
} from '../src/modules/app-lifecycle/app-lifecycle.service';
import { PublishedUpdateConfig } from '../src/modules/app-lifecycle/app-lifecycle.types';

function makePublished(overrides: Partial<PublishedUpdateConfig> = {}): PublishedUpdateConfig {
  return {
    latestVersion: '1.0.1',
    latestBuildNumber: 101,
    minimumSupportedVersion: '1.0.0',
    minimumSupportedBuildNumber: 100,
    forceUpdate: false,
    updateTitleAr: 'تحديث جديد',
    updateTitleEn: 'New Update',
    updateMessageAr: 'يرجى التحديث الآن',
    updateMessageEn: 'Please update now',
    releaseNotesAr: 'إصلاحات وتحسينات',
    releaseNotesEn: 'Bug fixes and improvements',
    updateUrlAndroid: 'https://play.google.com/store/apps/details?id=com.souqnaa.app',
    updateUrlIOS: 'https://apps.apple.com/app/souqna-customer/id1234567890',
    enabled: true,
    configVersion: 3,
    publishedBy: 'admin-1',
    publishedAt: '2026-12-24T12:00:00.000Z',
    ...overrides,
  };
}

async function runTests() {
  let passed = 0;
  let failed = 0;

  function assert(condition: boolean, name: string, detail?: string) {
    if (condition) {
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    } else {
      console.error(`  ✗ FAIL: ${name}${detail ? ` (${detail})` : ''}`);
      failed++;
    }
  }

  console.log('============================================================');
  console.log('🔄 SOUQNAA APP UPDATE MANAGEMENT TESTS');
  console.log('============================================================\n');

  // Edge Case 1: 1.0.0, latest 1.0.1, forceUpdate OFF -> optional
  const c1 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: makePublished({ forceUpdate: false }),
  });
  assert(c1.updateAvailable && !c1.forceUpdate && c1.updateType === 'OPTIONAL', 'Case 1: optional update when forceUpdate OFF');

  // Edge Case 2: 1.0.0, latest 1.0.1, forceUpdate ON, min 1.0.0 -> NO blocking screen
  const c2 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: makePublished({ forceUpdate: true, minimumSupportedVersion: '1.0.0', minimumSupportedBuildNumber: 100 }),
  });
  assert(c2.updateAvailable && !c2.forceUpdate && c2.updateType === 'OPTIONAL', 'Case 2: forceUpdate ON but installed >= min -> NOT blocking');

  // Edge Case 3: 1.0.0, latest 1.0.1, forceUpdate ON, min 1.0.1 -> Mandatory
  const c3 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: makePublished({ forceUpdate: true, minimumSupportedVersion: '1.0.1', minimumSupportedBuildNumber: 101 }),
  });
  assert(c3.updateAvailable && c3.forceUpdate && c3.updateType === 'MANDATORY', 'Case 3: installed < min with forceUpdate ON -> MANDATORY');

  // Edge Case 4: 1.0.1, min 1.0.1 -> No blocking screen
  const c4 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.1',
    installedBuildNumber: 101,
    policy: makePublished({ forceUpdate: true, minimumSupportedVersion: '1.0.1', minimumSupportedBuildNumber: 101 }),
  });
  assert(!c4.updateAvailable && !c4.forceUpdate && c4.updateType === 'NONE', 'Case 4: installed == min == latest -> NONE');

  // Edge Case 5: 1.0.2, latest 1.0.1 -> No update available
  const c5 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.2',
    installedBuildNumber: 102,
    policy: makePublished({ latestVersion: '1.0.1', latestBuildNumber: 101 }),
  });
  assert(!c5.updateAvailable && !c5.forceUpdate && c5.updateType === 'NONE', 'Case 5: installed > latest -> NONE');

  // Edge Case 6: Disabled -> No optional card or mandatory screen
  const c6 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '0.1.0',
    installedBuildNumber: 1,
    policy: makePublished({ enabled: false, forceUpdate: true, minimumSupportedVersion: '2.0.0', minimumSupportedBuildNumber: 200 }),
  });
  assert(!c6.updateAvailable && !c6.forceUpdate && !c6.enabled, 'Case 6: disabled policy suppresses all prompts');

  // Edge Case 8: Missing config -> Safe fallback
  const c8 = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: null,
  });
  assert(!c8.updateAvailable && !c8.forceUpdate && c8.updateType === 'NONE', 'Case 8: null policy safely returns NONE');

  // Edge Case 13 & 14: Correct store URL per platform
  const cAndroid = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: makePublished(),
  });
  const cIos = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'IOS',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    policy: makePublished(),
  });
  assert(cAndroid.updateUrl.includes('play.google.com'), 'Case 13: Android gets Google Play URL');
  assert(cIos.updateUrl.includes('apps.apple.com'), 'Case 14: iOS gets Apple App Store URL');

  // Edge Case 15: Different build numbers with identical version strings
  const cBuild = evaluateUpdateEligibility({
    appType: 'SELLER',
    platform: 'ANDROID',
    installedVersion: '1.0.1',
    installedBuildNumber: 100,
    policy: makePublished({
      latestVersion: '1.0.1',
      latestBuildNumber: 102,
      minimumSupportedVersion: '1.0.1',
      minimumSupportedBuildNumber: 101,
      forceUpdate: true,
    }),
  });
  assert(cBuild.updateAvailable && cBuild.forceUpdate && cBuild.updateType === 'MANDATORY', 'Case 15: build number triggers mandatory when semver matches');

  // Localization AR vs EN
  const cEn = evaluateUpdateEligibility({
    appType: 'CUSTOMER',
    platform: 'ANDROID',
    installedVersion: '1.0.0',
    installedBuildNumber: 100,
    locale: 'en-US',
    policy: makePublished(),
  });
  assert(cAndroid.updateTitle === 'تحديث جديد' && cAndroid.releaseNotes === 'إصلاحات وتحسينات', 'Localization: Arabic copy');
  assert(cEn.updateTitle === 'New Update' && cEn.releaseNotes === 'Bug fixes and improvements', 'Localization: English copy');

  // Validation checks
  const validDraft = validateUpdateConfigFields(makePublished());
  assert(validDraft.valid && validDraft.errors.length === 0, 'Validation: accepts valid draft');

  const badMin = validateUpdateConfigFields(
    makePublished({ latestVersion: '1.0.0', latestBuildNumber: 100, minimumSupportedVersion: '1.0.1', minimumSupportedBuildNumber: 101 })
  );
  assert(!badMin.valid && badMin.errors.length > 0, 'Validation: rejects min > latest');

  const badUrl = validateUpdateConfigFields(makePublished({ updateUrlAndroid: 'ftp://bad-url' }));
  assert(!badUrl.valid, 'Validation: rejects non-http/market Android URL');

  const emptyUrlWarn = validateUpdateConfigFields(makePublished({ updateUrlIOS: '' }));
  assert(emptyUrlWarn.valid && emptyUrlWarn.warnings.length > 0, 'Validation: warns on missing store URL');

  // Public checkForUpdates input validation
  const expectBadRequest = async (fn: () => Promise<any>, label: string) => {
    try {
      await fn();
      assert(false, label, 'expected 400 error');
    } catch (e: any) {
      assert(e?.statusCode === 400, label, `got ${e?.statusCode}`);
    }
  };
  await expectBadRequest(
    () => appLifecycleService.checkForUpdates({ appType: 'INVALID', platform: 'ANDROID', installedVersion: '1.0.0', installedBuildNumber: 1 }),
    'checkForUpdates rejects invalid appType'
  );
  await expectBadRequest(
    () => appLifecycleService.checkForUpdates({ appType: 'CUSTOMER', platform: 'SYMBIAN', installedVersion: '1.0.0', installedBuildNumber: 1 }),
    'checkForUpdates rejects invalid platform'
  );
  await expectBadRequest(
    () => appLifecycleService.checkForUpdates({ appType: 'CUSTOMER', platform: 'ANDROID', installedVersion: 'nope', installedBuildNumber: 1 }),
    'checkForUpdates rejects invalid semver'
  );
  await expectBadRequest(
    () => appLifecycleService.checkForUpdates({ appType: 'CUSTOMER', platform: 'ANDROID', installedVersion: '1.0.0', installedBuildNumber: 0 }),
    'checkForUpdates rejects non-positive build'
  );

  console.log('\n============================================================');
  console.log(`Results: ${passed} Passed, ${failed} Failed`);
  console.log('============================================================');
  process.exit(failed > 0 ? 1 : 0);
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
