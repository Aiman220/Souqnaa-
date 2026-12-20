/**
 * SOUQNAA Dynamic Legal CMS — Security, Integrity & Content Verification Tests
 * Run with: npx ts-node tests/legal-cms.test.ts
 */

import assert from 'assert';
import {
  sanitizeLegalHtml,
  stripHtmlToText,
  canTransitionStatus,
  isVersionMutable,
} from '../src/modules/legal/legal-html-sanitizer';
import { DEFAULT_LEGAL_DOCUMENTS, getDefaultLegalDocument } from '../src/modules/legal/legal-default-content';
import { LegalService } from '../src/modules/legal/legal.service';
import {
  diffStructuredDocuments,
  parseHtmlToStructuredDoc,
  renderStructuredDocToSafeHtml,
  validateAndNormalizeStructuredDoc,
  sanitizeLinkUrl,
} from '../src/modules/legal/legal-structured.util';
import { SYSTEM_PERMISSIONS } from '../src/modules/admin/admin-rbac.service';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`  PASS: ${name}`);
  } catch (err: any) {
    failed++;
    console.error(`  FAIL: ${name}`);
    console.error(`    ${err?.message || err}`);
  }
}

console.log('Running SOUQNAA Dynamic Legal CMS Tests...\n');

// 1. HTML Sanitization & Stored XSS Prevention
test('strips script tags and inner payload', () => {
  const dirty = '<p>Safe text</p><script>alert("xss")</script><p>More text</p>';
  const clean = sanitizeLegalHtml(dirty);
  assert(!clean.toLowerCase().includes('<script'));
  assert(!clean.includes('alert('));
  assert(clean.includes('<p>Safe text</p>'));
  assert(clean.includes('<p>More text</p>'));
});

test('strips iframe, object, embed, svg, style, form tags', () => {
  const dirty =
    '<iframe src="https://evil.test"></iframe><svg onload="alert(1)"></svg><style>body{display:none}</style><form action="/steal"><input/></form><h2>Valid</h2>';
  const clean = sanitizeLegalHtml(dirty);
  for (const forbidden of ['iframe', 'svg', 'style', 'form', 'input', 'onload']) {
    assert(!clean.toLowerCase().includes(forbidden), `Expected ${forbidden} to be stripped`);
  }
  assert(clean.includes('<h2>Valid</h2>'));
});

test('strips inline event handlers and style attributes', () => {
  const dirty = '<p onclick="alert(1)" style="color:red" onmouseover="evil()">Hello</p>';
  const clean = sanitizeLegalHtml(dirty);
  assert(!clean.includes('onclick'));
  assert(!clean.includes('style='));
  assert(!clean.includes('onmouseover'));
  assert(clean.includes('<p>Hello</p>'));
});

test('blocks javascript: and data: URLs including entity-encoded variants', () => {
  const dirty =
    '<a href="javascript:alert(1)">Bad1</a> ' +
    '<a href="&#x6a;avascript:alert(1)">Bad2</a> ' +
    '<a href="data:text/html,<script>alert(1)</script>">Bad3</a> ' +
    '<a href="https://www.souqnaa.com">Good</a>';
  const clean = sanitizeLegalHtml(dirty);
  assert(!clean.toLowerCase().includes('javascript:'));
  assert(!clean.toLowerCase().includes('data:text/html'));
  assert(clean.includes('href="https://www.souqnaa.com"'));
  assert(clean.includes('rel="noopener noreferrer"'));
  assert(clean.includes('target="_blank"'));
});

test('preserves safe semantic classes and strips unknown classes', () => {
  const dirty = '<div class="legal-notice evil-class"><p>Important notice</p></div>';
  const clean = sanitizeLegalHtml(dirty);
  assert(clean.includes('class="legal-notice"'));
  assert(!clean.includes('evil-class'));
});

test('strips HTML comments and conditional comments', () => {
  const dirty = '<!--[if IE]><script>alert(1)</script><![endif]--><p>Clean</p>';
  const clean = sanitizeLegalHtml(dirty);
  assert(!clean.includes('<!--'));
  assert(!clean.includes('script'));
  assert(clean.includes('<p>Clean</p>'));
});

test('stripHtmlToText produces clean readable plain text', () => {
  const text = stripHtmlToText('<h2>1. Title</h2><p>Line &amp; text</p>');
  assert(text.includes('1. Title'));
  assert(text.includes('Line & text'));
  assert(!text.includes('<'));
});

// 2. Publication State Machine & Immutability
test('DRAFT and IN_REVIEW are mutable; SCHEDULED, PUBLISHED, ARCHIVED are immutable', () => {
  assert.strictEqual(isVersionMutable('DRAFT'), true);
  assert.strictEqual(isVersionMutable('IN_REVIEW'), true);
  assert.strictEqual(isVersionMutable('SCHEDULED'), false);
  assert.strictEqual(isVersionMutable('PUBLISHED'), false);
  assert.strictEqual(isVersionMutable('ARCHIVED'), false);
});

test('valid status transitions enforced strictly', () => {
  assert.strictEqual(canTransitionStatus('DRAFT', 'IN_REVIEW'), true);
  assert.strictEqual(canTransitionStatus('DRAFT', 'SCHEDULED'), true);
  assert.strictEqual(canTransitionStatus('DRAFT', 'PUBLISHED'), true);
  assert.strictEqual(canTransitionStatus('SCHEDULED', 'DRAFT'), true);
  assert.strictEqual(canTransitionStatus('SCHEDULED', 'PUBLISHED'), true);
  assert.strictEqual(canTransitionStatus('PUBLISHED', 'DRAFT'), false);
  assert.strictEqual(canTransitionStatus('PUBLISHED', 'PUBLISHED'), false);
  assert.strictEqual(canTransitionStatus('PUBLISHED', 'ARCHIVED'), true);
  assert.strictEqual(canTransitionStatus('ARCHIVED', 'PUBLISHED'), false);
  assert.strictEqual(canTransitionStatus('ARCHIVED', 'DRAFT'), false);
});

// 3. Default Documents Completeness & Verified Backend Alignment
test('all 4 distinct audience/type documents exist with unique slugs', () => {
  assert.strictEqual(DEFAULT_LEGAL_DOCUMENTS.length, 4);
  const slugs = new Set(DEFAULT_LEGAL_DOCUMENTS.map((d) => d.slug));
  assert.strictEqual(slugs.size, 4);
  assert(getDefaultLegalDocument('CUSTOMER', 'PRIVACY_POLICY'));
  assert(getDefaultLegalDocument('CUSTOMER', 'TERMS_CONDITIONS'));
  assert(getDefaultLegalDocument('SELLER', 'PRIVACY_POLICY'));
  assert(getDefaultLegalDocument('SELLER', 'TERMS_CONDITIONS'));
});

test('Customer Privacy Policy has 12 sections (AR & EN)', () => {
  const doc = getDefaultLegalDocument('CUSTOMER', 'PRIVACY_POLICY')!;
  assert.strictEqual((doc.contentHtmlAr.match(/<section\b/g) || []).length, 12);
  assert.strictEqual((doc.contentHtmlEn.match(/<section\b/g) || []).length, 12);
});

test('Customer Terms & Conditions has 28 sections and reflects verified 14-day default refund window', () => {
  const doc = getDefaultLegalDocument('CUSTOMER', 'TERMS_CONDITIONS')!;
  assert.strictEqual((doc.contentHtmlAr.match(/<section\b/g) || []).length, 28);
  assert.strictEqual((doc.contentHtmlEn.match(/<section\b/g) || []).length, 28);
  assert(doc.contentHtmlAr.includes('14 يوماً'));
  assert(doc.contentHtmlEn.includes('14 days'));
});

test('Seller Privacy Policy has 11 sections (AR & EN)', () => {
  const doc = getDefaultLegalDocument('SELLER', 'PRIVACY_POLICY')!;
  assert.strictEqual((doc.contentHtmlAr.match(/<section\b/g) || []).length, 11);
  assert.strictEqual((doc.contentHtmlEn.match(/<section\b/g) || []).length, 11);
});

test('Seller Terms & Conditions has 40 sections and avoids invented commission rates', () => {
  const doc = getDefaultLegalDocument('SELLER', 'TERMS_CONDITIONS')!;
  assert.strictEqual((doc.contentHtmlAr.match(/<section\b/g) || []).length, 40);
  assert.strictEqual((doc.contentHtmlEn.match(/<section\b/g) || []).length, 40);
  // Must NOT invent fixed percentages in commission section
  const commSectionEn = doc.contentHtmlEn.split('id="section-24"')[1].split('</section>')[0];
  assert(!/\d+%/.test(commSectionEn), 'Seller Terms commission section must not hardcode unverified % rates');
});

test('normalizers strictly separate audiences, types, and languages', () => {
  assert.strictEqual(LegalService.normalizeAudience('SELLER'), 'SELLER');
  assert.strictEqual(LegalService.normalizeAudience('seller'), 'SELLER');
  assert.strictEqual(LegalService.normalizeAudience('customer'), 'CUSTOMER');
  assert.strictEqual(LegalService.normalizeAudience(undefined), 'CUSTOMER');
  assert.strictEqual(LegalService.normalizeType('privacy-policy'), 'PRIVACY_POLICY');
  assert.strictEqual(LegalService.normalizeType('terms_conditions'), 'TERMS_CONDITIONS');
  assert.strictEqual(LegalService.normalizeLang('en-US'), 'en');
  assert.strictEqual(LegalService.normalizeLang('ar-YE'), 'ar');
  assert.throws(() => LegalService.normalizeType('unknown_type'));
});

test('all default documents survive sanitizeLegalHtml cleanly', () => {
  for (const doc of DEFAULT_LEGAL_DOCUMENTS) {
    const cleanAr = sanitizeLegalHtml(doc.contentHtmlAr);
    const cleanEn = sanitizeLegalHtml(doc.contentHtmlEn);
    assert(stripHtmlToText(cleanAr).length > 500);
    assert(stripHtmlToText(cleanEn).length > 500);
    assert(!cleanAr.includes('<script'));
    assert(!cleanEn.includes('<script'));
  }
});

// 4. Structured Document Engine, Safe HTML Rendering, Diff & RBAC
test('structured document engine normalizes unique section IDs and blocks unsafe links', () => {
  const normalized = validateAndNormalizeStructuredDoc(
    {
      schemaVersion: 1,
      language: 'ar',
      direction: 'rtl',
      title: 'وثيقة',
      summary: 'ملخص',
      sections: [
        {
          id: 'section-dup',
          order: 1,
          headingLevel: 'h2',
          title: 'ثاني',
          blocks: [
            {
              id: 'b1',
              type: 'paragraph',
              align: 'start',
              runs: [{ text: 'اضغط هنا', bold: true, link: 'javascript:alert(1)' }],
            },
          ],
        },
        {
          id: 'section-dup',
          order: 0,
          headingLevel: 'h2',
          title: 'أول',
          blocks: [
            {
              id: 'b1',
              type: 'paragraph',
              align: 'center',
              runs: [{ text: 'رابط آمن', italic: true, link: 'https://www.souqnaa.com' }],
            },
          ],
        },
      ],
    },
    'ar'
  );
  assert.strictEqual(normalized.sections.length, 2);
  assert.notStrictEqual(normalized.sections[0].id, normalized.sections[1].id);
  const html = renderStructuredDocToSafeHtml(normalized);
  assert(!html.toLowerCase().includes('javascript:'));
  assert(html.includes('href="https://www.souqnaa.com"'));
  assert(html.includes('rel="noopener noreferrer"'));
  assert(html.includes('<em>رابط آمن</em>'));
  assert(html.includes('<strong>اضغط هنا</strong>'));
  assert.strictEqual(sanitizeLinkUrl('mailto:privacy@souqnaa.com'), 'mailto:privacy@souqnaa.com');
  assert.strictEqual(sanitizeLinkUrl('data:text/html,xss'), undefined);
});

test('structured HTML round-trip works for all 4 default AR/EN documents', () => {
  for (const doc of DEFAULT_LEGAL_DOCUMENTS) {
    const arStruct = parseHtmlToStructuredDoc(doc.contentHtmlAr, 'ar', doc.titleAr, doc.summaryAr);
    const enStruct = parseHtmlToStructuredDoc(doc.contentHtmlEn, 'en', doc.titleEn, doc.summaryEn);
    assert(arStruct.sections.length >= 11);
    assert(enStruct.sections.length >= 11);
    const arRendered = renderStructuredDocToSafeHtml(arStruct);
    const enRendered = renderStructuredDocToSafeHtml(enStruct);
    assert(!arRendered.includes('<script'));
    assert(!enRendered.includes('<script'));
  }
});

test('diffStructuredDocuments accurately flags added, removed, modified sections, headings, and metadata', () => {
  const before = validateAndNormalizeStructuredDoc(
    {
      schemaVersion: 1,
      language: 'en',
      direction: 'ltr',
      title: 'Terms v1',
      summary: 'S1',
      sections: [
        {
          id: 'section-1',
          order: 0,
          headingLevel: 'h2',
          title: '1. Intro',
          blocks: [{ id: 'b1', type: 'paragraph', align: 'start', runs: [{ text: 'Original paragraph.' }] }],
        },
        {
          id: 'section-2',
          order: 1,
          headingLevel: 'h2',
          title: '2. Old Clause',
          blocks: [{ id: 'b2', type: 'paragraph', align: 'start', runs: [{ text: 'Removed text.' }] }],
        },
      ],
    },
    'en'
  );
  const after = validateAndNormalizeStructuredDoc(
    {
      schemaVersion: 1,
      language: 'en',
      direction: 'ltr',
      title: 'Terms v2',
      summary: 'S2',
      sections: [
        {
          id: 'section-1',
          order: 0,
          headingLevel: 'h2',
          title: '1. Introduction',
          blocks: [{ id: 'b1', type: 'paragraph', align: 'start', runs: [{ text: 'Updated paragraph.' }] }],
        },
        {
          id: 'section-3',
          order: 1,
          headingLevel: 'h2',
          title: '3. New Clause',
          blocks: [{ id: 'b3', type: 'paragraph', align: 'start', runs: [{ text: 'Brand new clause.' }] }],
        },
      ],
    },
    'en'
  );

  const diff = diffStructuredDocuments(before, after, [
    { field: 'versionLabel', before: '1.0', after: '2.0' },
    { field: 'status', before: 'PUBLISHED', after: 'DRAFT' },
  ]);
  assert.strictEqual(diff.summary.addedSections, 1);
  assert.strictEqual(diff.summary.removedSections, 1);
  assert.strictEqual(diff.summary.modifiedSections, 1);
  assert.strictEqual(diff.summary.changedHeadings, 1);
  assert.strictEqual(diff.summary.modifiedBlocks, 1);
  assert.strictEqual(diff.metadataChanges.length, 2);
});

test('all 4 granular legal RBAC permissions are registered in SYSTEM_PERMISSIONS', () => {
  const actions = new Set(SYSTEM_PERMISSIONS.map((p) => p.action));
  for (const perm of ['legal:view', 'legal:edit', 'legal:review', 'legal:publish']) {
    assert(actions.has(perm), `Missing permission: ${perm}`);
  }
});

console.log(`\nResults: ${passed} passed, ${failed} failed.`);
process.exit(failed > 0 ? 1 : 0);
