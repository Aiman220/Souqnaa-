/**
 * SOUQNAA Structured Legal Document Engine
 *
 * - Zod validation for structured JSON documents (metadata, ordered sections,
 *   unique section IDs, heading hierarchy, rich text runs, lists, links, alignment).
 * - Deterministic safe HTML generator (strictly escaped text + allowlisted protocols).
 * - HTML-to-Structured importer (for migrating legacy HTML or safe paste import).
 * - Structured Revision Diff Engine (added/removed/modified sections, headings,
 *   paragraphs, and metadata changes).
 */

import { z } from 'zod';
import { sanitizeLegalHtml } from './legal-html-sanitizer';

export const ALLOWED_PROTOCOLS_RE = /^(https?:|mailto:|tel:|#)/i;

export function sanitizeLinkUrl(raw?: string | null): string | undefined {
  if (!raw || typeof raw !== 'string') return undefined;
  const cleaned = raw.replace(/[\u0000-\u001F\u007F\s]+/g, '').trim();
  if (!cleaned) return undefined;
  if (cleaned.startsWith('#')) {
    return /^#[a-zA-Z0-9_-]{1,80}$/.test(cleaned) ? cleaned : undefined;
  }
  if (!ALLOWED_PROTOCOLS_RE.test(cleaned)) {
    return undefined;
  }
  return raw.trim().slice(0, 500);
}

export const textRunSchema = z.object({
  text: z.string().max(10000),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  strikethrough: z.boolean().optional(),
  fontSize: z.enum(['sm', 'base', 'lg', 'xl']).optional(),
  link: z.string().max(500).optional(),
});

export const structuredBlockSchema = z.object({
  id: z.string().min(1).max(80),
  type: z.enum([
    'h1',
    'h2',
    'h3',
    'paragraph',
    'quote',
    'notice',
    'warning',
    'bullet_list',
    'numbered_list',
  ]),
  align: z.enum(['start', 'center', 'end', 'justify']).optional().default('start'),
  runs: z.array(textRunSchema).max(200).default([]),
  items: z.array(z.array(textRunSchema).max(100)).max(200).optional(),
});

export const structuredSectionSchema = z.object({
  id: z.string().min(1).max(80),
  order: z.number().int().min(0).max(500),
  headingLevel: z.enum(['h1', 'h2', 'h3']).default('h2'),
  title: z.string().min(1).max(300),
  blocks: z.array(structuredBlockSchema).max(300).default([]),
});

export const structuredLegalDocumentSchema = z.object({
  schemaVersion: z.number().int().min(1).max(10).default(1),
  language: z.enum(['ar', 'en']),
  direction: z.enum(['rtl', 'ltr']),
  title: z.string().max(250).default(''),
  summary: z.string().max(1500).default(''),
  sections: z.array(structuredSectionSchema).max(200),
});

export type TextRun = z.infer<typeof textRunSchema>;
export type StructuredBlock = z.infer<typeof structuredBlockSchema>;
export type StructuredSection = z.infer<typeof structuredSectionSchema>;
export type StructuredLegalDocument = z.infer<typeof structuredLegalDocumentSchema>;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderRun(run: TextRun): string {
  if (!run.text) return '';
  let content = escapeHtml(run.text);
  if (run.bold) content = `<strong>${content}</strong>`;
  if (run.italic) content = `<em>${content}</em>`;
  if (run.underline) content = `<u>${content}</u>`;
  if (run.strikethrough) content = `<s>${content}</s>`;
  if (run.fontSize && run.fontSize !== 'base') {
    content = `<span data-size="${run.fontSize}">${content}</span>`;
  }
  const safeHref = sanitizeLinkUrl(run.link);
  if (safeHref) {
    content = `<a href="${escapeHtml(safeHref)}" rel="noopener noreferrer" target="_blank">${content}</a>`;
  }
  return content;
}

function renderRuns(runs: TextRun[]): string {
  return runs.map(renderRun).join('');
}

function runsToPlainText(runs: TextRun[]): string {
  return runs.map((r) => r.text).join('').trim();
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

function stripInlineTags(html: string): string {
  return decodeHtmlEntities(
    html
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<[^>]+>/g, '')
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Validates and normalizes a structured document payload from Admin Panel.
 * Ensures unique section IDs, ordered sections, and sanitized links.
 */
export function validateAndNormalizeStructuredDoc(
  raw: unknown,
  expectedLang: 'ar' | 'en'
): StructuredLegalDocument {
  const parsed = structuredLegalDocumentSchema.parse(raw);
  const seenIds = new Set<string>();
  const normalizedSections: StructuredSection[] = parsed.sections
    .slice()
    .sort((a, b) => a.order - b.order)
    .map((sec, sIdx) => {
      let safeId = sec.id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || `section-${sIdx + 1}`;
      while (seenIds.has(safeId)) {
        safeId = `${safeId}-${sIdx + 1}`;
      }
      seenIds.add(safeId);

      const seenBlockIds = new Set<string>();
      const normalizedBlocks = sec.blocks.map((blk, bIdx) => {
        let bId = blk.id.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 64) || `blk-${sIdx + 1}-${bIdx + 1}`;
        while (seenBlockIds.has(bId)) {
          bId = `${bId}-${bIdx + 1}`;
        }
        seenBlockIds.add(bId);

        const normRuns = blk.runs.map((r) => ({
          ...r,
          link: sanitizeLinkUrl(r.link),
        }));
        const normItems = blk.items?.map((itemRuns) =>
          itemRuns.map((r) => ({
            ...r,
            link: sanitizeLinkUrl(r.link),
          }))
        );

        return {
          ...blk,
          id: bId,
          runs: normRuns,
          ...(normItems ? { items: normItems } : {}),
        };
      });

      return {
        ...sec,
        id: safeId,
        order: sIdx,
        title: sec.title.trim(),
        blocks: normalizedBlocks,
      };
    });

  return {
    schemaVersion: 1,
    language: expectedLang,
    direction: expectedLang === 'ar' ? 'rtl' : 'ltr',
    title: parsed.title.trim(),
    summary: parsed.summary.trim(),
    sections: normalizedSections,
  };
}

/**
 * Generates deterministic, sanitized HTML from a validated structured legal document.
 * Mobile apps & web views receive safe HTML guaranteed free of XSS payloads.
 */
export function renderStructuredDocToSafeHtml(doc: StructuredLegalDocument): string {
  const parts: string[] = [];
  for (const section of doc.sections.slice().sort((a, b) => a.order - b.order)) {
    const safeId = escapeHtml(section.id.startsWith('section-') ? section.id : `section-${section.id}`);
    const hTag = section.headingLevel || 'h2';
    parts.push(`<section id="${safeId}" dir="${doc.direction}">`);
    parts.push(`<${hTag}>${escapeHtml(section.title)}</${hTag}>`);

    for (const block of section.blocks) {
      const htmlRuns = renderRuns(block.runs);
      switch (block.type) {
        case 'h1':
        case 'h2':
        case 'h3':
          if (htmlRuns.trim()) parts.push(`<${block.type}>${htmlRuns}</${block.type}>`);
          break;
        case 'paragraph':
          if (htmlRuns.trim()) parts.push(`<p>${htmlRuns}</p>`);
          break;
        case 'quote':
          if (htmlRuns.trim()) parts.push(`<blockquote><p>${htmlRuns}</p></blockquote>`);
          break;
        case 'notice':
          if (htmlRuns.trim()) parts.push(`<div class="legal-notice"><p>${htmlRuns}</p></div>`);
          break;
        case 'warning':
          if (htmlRuns.trim()) parts.push(`<div class="legal-warning"><p>${htmlRuns}</p></div>`);
          break;
        case 'bullet_list':
        case 'numbered_list': {
          const listTag = block.type === 'numbered_list' ? 'ol' : 'ul';
          const items = (block.items || [])
            .map((ir) => renderRuns(ir))
            .filter((s) => s.trim().length > 0);
          if (items.length > 0) {
            parts.push(`<${listTag}>${items.map((it) => `<li>${it}</li>`).join('')}</${listTag}>`);
          }
          break;
        }
      }
    }
    parts.push('</section>');
  }
  return sanitizeLegalHtml(parts.join('\n'));
}

/**
 * Safely imports sanitized HTML into a structured legal document (migration & paste support).
 */
export function parseHtmlToStructuredDoc(
  rawHtml: string,
  language: 'ar' | 'en',
  title = '',
  summary = ''
): StructuredLegalDocument {
  const safe = sanitizeLegalHtml(rawHtml);
  const direction: 'rtl' | 'ltr' = language === 'ar' ? 'rtl' : 'ltr';
  const sections: StructuredSection[] = [];

  const sectionRe = /<section\b[^>]*?(?:id="([^"]*)")?[^>]*>([\s\S]*?)<\/section>/gi;
  const h2Re = /<(h[1-3])\b[^>]*>([\s\S]*?)<\/\1>/i;
  const blockRe =
    /<(div)\b[^>]*class="([^"]*)"[^>]*>([\s\S]*?)<\/div>|<(h1|h2|h3|h4|p|ul|ol|blockquote)\b[^>]*>([\s\S]*?)<\/\4>/gi;
  const liRe = /<li\b[^>]*>([\s\S]*?)<\/li>/gi;

  const parseBlocks = (body: string, sIdx: number): StructuredBlock[] => {
    const blocks: StructuredBlock[] = [];
    let bIdx = 0;
    let m: RegExpExecArray | null;
    blockRe.lastIndex = 0;
    while ((m = blockRe.exec(body)) !== null) {
      bIdx++;
      if (m[1]) {
        const cls = (m[2] || '').toLowerCase();
        const text = stripInlineTags(m[3] || '');
        if (!text) continue;
        blocks.push({
          id: `b-${sIdx}-${bIdx}`,
          type: cls.includes('warning') ? 'warning' : 'notice',
          align: 'start',
          runs: [{ text }],
        });
        continue;
      }
      const tag = (m[4] || '').toLowerCase();
      const inner = m[5] || '';
      if (tag === 'h1' || tag === 'h2' || tag === 'h3' || tag === 'h4') {
        const text = stripInlineTags(inner);
        if (!text) continue;
        blocks.push({
          id: `b-${sIdx}-${bIdx}`,
          type: tag === 'h4' ? 'h3' : (tag as 'h1' | 'h2' | 'h3'),
          align: 'start',
          runs: [{ text }],
        });
      } else if (tag === 'p' || tag === 'blockquote') {
        const text = stripInlineTags(inner);
        if (!text) continue;
        blocks.push({
          id: `b-${sIdx}-${bIdx}`,
          type: tag === 'blockquote' ? 'quote' : 'paragraph',
          align: 'start',
          runs: [{ text }],
        });
      } else if (tag === 'ul' || tag === 'ol') {
        const items: TextRun[][] = [];
        let lm: RegExpExecArray | null;
        liRe.lastIndex = 0;
        while ((lm = liRe.exec(inner)) !== null) {
          const text = stripInlineTags(lm[1] || '');
          if (text) items.push([{ text }]);
        }
        if (items.length > 0) {
          blocks.push({
            id: `b-${sIdx}-${bIdx}`,
            type: tag === 'ol' ? 'numbered_list' : 'bullet_list',
            align: 'start',
            runs: [],
            items,
          });
        }
      }
    }
    return blocks;
  };

  let sm: RegExpExecArray | null;
  let sIdx = 0;
  while ((sm = sectionRe.exec(safe)) !== null) {
    sIdx++;
    const rawId = (sm[1] || `section-${sIdx}`).trim();
    const inner = sm[2] || '';
    const hm = h2Re.exec(inner);
    const secTitle = hm ? stripInlineTags(hm[2]) : `${language === 'ar' ? 'بند' : 'Section'} ${sIdx}`;
    const hLevel = hm ? (hm[1].toLowerCase() as 'h1' | 'h2' | 'h3') : 'h2';
    const body = hm ? inner.replace(hm[0], '') : inner;
    sections.push({
      id: rawId || `section-${sIdx}`,
      order: sIdx - 1,
      headingLevel: hLevel,
      title: secTitle,
      blocks: parseBlocks(body, sIdx),
    });
  }

  if (sections.length === 0 && stripInlineTags(safe)) {
    sections.push({
      id: 'section-1',
      order: 0,
      headingLevel: 'h2',
      title: title || (language === 'ar' ? 'محتوى الوثيقة' : 'Document Content'),
      blocks: parseBlocks(safe, 1),
    });
  }

  return {
    schemaVersion: 1,
    language,
    direction,
    title,
    summary,
    sections,
  };
}

// ═══════════════════════════════════════════════════════════════
// STRUCTURED REVISION DIFF ENGINE
// ═══════════════════════════════════════════════════════════════

export type DiffStatus = 'ADDED' | 'REMOVED' | 'MODIFIED' | 'UNCHANGED';

export interface BlockDiffEntry {
  blockId: string;
  type: StructuredBlock['type'];
  status: DiffStatus;
  beforeText: string;
  afterText: string;
}

export interface SectionDiffEntry {
  sectionId: string;
  status: DiffStatus;
  headingChanged: boolean;
  beforeTitle: string;
  afterTitle: string;
  blocks: BlockDiffEntry[];
}

export interface MetadataDiffEntry {
  field: string;
  before: string;
  after: string;
}

export interface DocumentRevisionDiff {
  language: 'ar' | 'en';
  summary: {
    addedSections: number;
    removedSections: number;
    modifiedSections: number;
    changedHeadings: number;
    addedBlocks: number;
    removedBlocks: number;
    modifiedBlocks: number;
  };
  metadataChanges: MetadataDiffEntry[];
  sections: SectionDiffEntry[];
}

function blockToPlainText(block?: StructuredBlock | null): string {
  if (!block) return '';
  if (block.type === 'bullet_list' || block.type === 'numbered_list') {
    return (block.items || [])
      .map((ir, idx) =>
        block.type === 'numbered_list'
          ? `${idx + 1}. ${runsToPlainText(ir)}`
          : `• ${runsToPlainText(ir)}`
      )
      .join('\n');
  }
  return runsToPlainText(block.runs);
}

export function diffStructuredDocuments(
  before: StructuredLegalDocument,
  after: StructuredLegalDocument,
  metadataPairs: Array<{ field: string; before: string; after: string }> = []
): DocumentRevisionDiff {
  const metadataChanges: MetadataDiffEntry[] = metadataPairs.filter((p) => p.before !== p.after);

  const beforeMap = new Map(before.sections.map((s) => [s.id, s]));
  const afterMap = new Map(after.sections.map((s) => [s.id, s]));
  const orderedIds: string[] = [];
  for (const s of after.sections) {
    if (!orderedIds.includes(s.id)) orderedIds.push(s.id);
  }
  for (const s of before.sections) {
    if (!orderedIds.includes(s.id)) orderedIds.push(s.id);
  }

  let addedSections = 0;
  let removedSections = 0;
  let modifiedSections = 0;
  let changedHeadings = 0;
  let addedBlocks = 0;
  let removedBlocks = 0;
  let modifiedBlocks = 0;

  const sections: SectionDiffEntry[] = [];

  for (const id of orderedIds) {
    const bSec = beforeMap.get(id);
    const aSec = afterMap.get(id);

    if (!bSec && aSec) {
      addedSections++;
      const blocks: BlockDiffEntry[] = aSec.blocks.map((blk) => {
        addedBlocks++;
        return {
          blockId: blk.id,
          type: blk.type,
          status: 'ADDED',
          beforeText: '',
          afterText: blockToPlainText(blk),
        };
      });
      sections.push({
        sectionId: id,
        status: 'ADDED',
        headingChanged: true,
        beforeTitle: '',
        afterTitle: aSec.title,
        blocks,
      });
      continue;
    }

    if (bSec && !aSec) {
      removedSections++;
      const blocks: BlockDiffEntry[] = bSec.blocks.map((blk) => {
        removedBlocks++;
        return {
          blockId: blk.id,
          type: blk.type,
          status: 'REMOVED',
          beforeText: blockToPlainText(blk),
          afterText: '',
        };
      });
      sections.push({
        sectionId: id,
        status: 'REMOVED',
        headingChanged: true,
        beforeTitle: bSec.title,
        afterTitle: '',
        blocks,
      });
      continue;
    }

    const headingChanged = bSec!.title !== aSec!.title || bSec!.headingLevel !== aSec!.headingLevel;
    if (headingChanged) changedHeadings++;

    const maxLen = Math.max(bSec!.blocks.length, aSec!.blocks.length);
    const blocks: BlockDiffEntry[] = [];
    let anyBlockChange = false;

    for (let i = 0; i < maxLen; i++) {
      const bb = bSec!.blocks[i];
      const ab = aSec!.blocks[i];
      const bt = blockToPlainText(bb);
      const at = blockToPlainText(ab);

      if (!bb && ab) {
        addedBlocks++;
        anyBlockChange = true;
        blocks.push({ blockId: ab.id, type: ab.type, status: 'ADDED', beforeText: '', afterText: at });
      } else if (bb && !ab) {
        removedBlocks++;
        anyBlockChange = true;
        blocks.push({ blockId: bb.id, type: bb.type, status: 'REMOVED', beforeText: bt, afterText: '' });
      } else if (bt !== at || bb!.type !== ab!.type || bb!.align !== ab!.align) {
        modifiedBlocks++;
        anyBlockChange = true;
        blocks.push({
          blockId: ab!.id,
          type: ab!.type,
          status: 'MODIFIED',
          beforeText: bt,
          afterText: at,
        });
      } else {
        blocks.push({
          blockId: ab!.id,
          type: ab!.type,
          status: 'UNCHANGED',
          beforeText: bt,
          afterText: at,
        });
      }
    }

    const secStatus: DiffStatus = headingChanged || anyBlockChange ? 'MODIFIED' : 'UNCHANGED';
    if (secStatus === 'MODIFIED') modifiedSections++;

    sections.push({
      sectionId: id,
      status: secStatus,
      headingChanged,
      beforeTitle: bSec!.title,
      afterTitle: aSec!.title,
      blocks,
    });
  }

  return {
    language: after.language,
    summary: {
      addedSections,
      removedSections,
      modifiedSections,
      changedHeadings,
      addedBlocks,
      removedBlocks,
      modifiedBlocks,
    },
    metadataChanges,
    sections,
  };
}
