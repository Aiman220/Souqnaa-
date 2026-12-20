/**
 * Strict allowlist HTML sanitizer & state-machine validator for SOUQNAA Legal CMS.
 * Prevents stored XSS while preserving clean semantic legal document formatting.
 */

const ALLOWED_TAGS = new Set([
  'h1',
  'h2',
  'h3',
  'h4',
  'p',
  'br',
  'hr',
  'ul',
  'ol',
  'li',
  'strong',
  'b',
  'em',
  'i',
  'u',
  's',
  'blockquote',
  'a',
  'table',
  'thead',
  'tbody',
  'tr',
  'th',
  'td',
  'div',
  'span',
  'section',
]);

const VOID_TAGS = new Set(['br', 'hr']);

const DANGEROUS_CONTENT_TAGS = [
  'script',
  'style',
  'iframe',
  'object',
  'embed',
  'applet',
  'form',
  'input',
  'button',
  'select',
  'textarea',
  'svg',
  'math',
  'noscript',
  'template',
  'link',
  'meta',
  'base',
];

const ALLOWED_PROTOCOLS = /^(https?:|mailto:|tel:)/i;

function decodeNumericEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);?/gi, (_m, hex) => {
      const code = parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&#([0-9]+);?/g, (_m, dec) => {
      const code = parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/&colon;/gi, ':')
    .replace(/&tab;/gi, '')
    .replace(/&newline;/gi, '');
}

function escapeAttribute(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function sanitizeUrl(rawUrl: string): string | null {
  const decoded = decodeNumericEntities(rawUrl)
    .replace(/[\u0000-\u001F\u007F\s]+/g, '')
    .trim();
  if (!decoded) return null;
  if (decoded.startsWith('#')) {
    return /^#[a-zA-Z0-9_-]{1,80}$/.test(decoded) ? decoded : null;
  }
  if (!ALLOWED_PROTOCOLS.test(decoded)) {
    return null;
  }
  return rawUrl.trim();
}

function sanitizeAttributes(tag: string, rawAttrs: string): string {
  const kept: string[] = [];
  const attrRegex = /([a-zA-Z][a-zA-Z0-9:-]*)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let match: RegExpExecArray | null;

  let hasHref = false;
  while ((match = attrRegex.exec(rawAttrs)) !== null) {
    const name = match[1].toLowerCase();
    const value = match[2] ?? match[3] ?? match[4] ?? '';

    // Never allow inline event handlers or inline style overrides
    if (name.startsWith('on') || name === 'style' || name === 'srcdoc' || name === 'formaction') {
      continue;
    }

    if (tag === 'a') {
      if (name === 'href') {
        const safeHref = sanitizeUrl(value);
        if (safeHref) {
          kept.push(`href="${escapeAttribute(safeHref)}"`);
          hasHref = true;
        }
      } else if (name === 'title') {
        kept.push(`title="${escapeAttribute(value.slice(0, 200))}"`);
      }
      continue;
    }

    if (name === 'id' && /^section-[a-zA-Z0-9_-]{1,64}$/.test(value)) {
      kept.push(`id="${escapeAttribute(value)}"`);
      continue;
    }

    if (name === 'dir' && (value.toLowerCase() === 'ltr' || value.toLowerCase() === 'rtl' || value.toLowerCase() === 'auto')) {
      kept.push(`dir="${value.toLowerCase()}"`);
      continue;
    }

    if (name === 'class') {
      // Allow only safe semantic classes used by the legal editor
      const safeClasses = value
        .split(/\s+/)
        .filter((c) => ['legal-notice', 'legal-callout', 'legal-warning', 'legal-list'].includes(c));
      if (safeClasses.length > 0) {
        kept.push(`class="${safeClasses.join(' ')}"`);
      }
      continue;
    }

    if ((tag === 'td' || tag === 'th') && (name === 'colspan' || name === 'rowspan')) {
      const span = parseInt(value, 10);
      if (Number.isFinite(span) && span >= 1 && span <= 20) {
        kept.push(`${name}="${span}"`);
      }
    }
  }

  if (tag === 'a' && hasHref) {
    kept.push('rel="noopener noreferrer"');
    kept.push('target="_blank"');
  }

  return kept.length > 0 ? ` ${kept.join(' ')}` : '';
}

/**
 * Sanitizes rich-text HTML authored in the Admin Panel before storing or serving.
 */
export function sanitizeLegalHtml(input: string): string {
  if (!input || typeof input !== 'string') return '';

  let html = input
    // Strip null bytes
    .replace(/\u0000/g, '')
    // Strip HTML comments (including conditional comments)
    .replace(/<!--[\s\S]*?-->/g, '')
    // Strip CDATA & processing instructions
    .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, '')
    .replace(/<\?[\s\S]*?\?>/g, '')
    .replace(/<![a-zA-Z][\s\S]*?>/g, '');

  // Strip dangerous tags and all inner content
  for (const tag of DANGEROUS_CONTENT_TAGS) {
    const pairedRegex = new RegExp(`<\\s*${tag}\\b[^>]*>[\\s\\S]*?<\\s*/\\s*${tag}\\s*>`, 'gi');
    const selfClosingRegex = new RegExp(`<\\s*${tag}\\b[^>]*/?\\s*>`, 'gi');
    html = html.replace(pairedRegex, '').replace(selfClosingRegex, '');
  }

  // Filter every remaining tag through the strict allowlist
  html = html.replace(/<\s*(\/?)\s*([a-zA-Z][a-zA-Z0-9:-]*)([^>]*)>/g, (_full, slash: string, rawTag: string, rawAttrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      return '';
    }
    if (slash === '/') {
      return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
    }
    const safeAttrs = sanitizeAttributes(tag, rawAttrs || '');
    return VOID_TAGS.has(tag) ? `<${tag}${safeAttrs} />` : `<${tag}${safeAttrs}>`;
  });

  // Neutralize any stray script/javascript literals inside remaining broken angle brackets
  html = html.replace(/<(?=\s*(?:script|iframe|svg|img|object|embed)\b)/gi, '&lt;');

  return html.trim();
}

/**
 * Strips all HTML tags for plain-text previews, summaries, or validation checks.
 */
export function stripHtmlToText(input: string): string {
  if (!input) return '';
  return sanitizeLegalHtml(input)
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|h1|h2|h3|h4|li|div|section|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export type LegalStatusValue = 'DRAFT' | 'IN_REVIEW' | 'SCHEDULED' | 'PUBLISHED' | 'ARCHIVED';

const ALLOWED_STATUS_TRANSITIONS: Record<LegalStatusValue, LegalStatusValue[]> = {
  DRAFT: ['DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED'],
  IN_REVIEW: ['DRAFT', 'IN_REVIEW', 'SCHEDULED', 'PUBLISHED'],
  SCHEDULED: ['DRAFT', 'SCHEDULED', 'PUBLISHED'],
  // Published and archived versions are immutable! Editing or rollback creates a NEW version.
  PUBLISHED: ['ARCHIVED'],
  ARCHIVED: [],
};

export function isVersionMutable(status: LegalStatusValue): boolean {
  return status === 'DRAFT' || status === 'IN_REVIEW';
}

export function canTransitionStatus(from: LegalStatusValue, to: LegalStatusValue): boolean {
  return ALLOWED_STATUS_TRANSITIONS[from]?.includes(to) ?? false;
}
