const PLACEHOLDER_LOCATION_REGEX =
  /(?:تم\s*تحديد\s*الموقع(?:\s*على\s*الخريطة)?|(?:ال)?موقع\s*(?:ال)?محدد(?:\s*على\s*الخريطة)?)(?:\s*\([^)]*\))?/gi;

const COORDINATE_PAIR_REGEX =
  /\(?\s*(?:(?:الإحداثيات|الاحداثيات|coordinates|coords)\s*[:：]?\s*)?(?:(?:lat|latitude|خط\s*العرض)\s*[:=：]?\s*)?-?\d{1,3}\.\d{2,}\s*°?\s*[NnSs]?\s*[,،;:\s/]+\s*(?:(?:lng|lon|long|longitude|خط\s*الطول)\s*[:=：]?\s*)?-?\d{1,3}\.\d{2,}\s*°?\s*[EeWw]?\s*\)?/gi;

const COMMA_COORDINATE_REGEX =
  /\(?\s*(?:(?:الإحداثيات|الاحداثيات|coordinates|coords)\s*[:：]?\s*)?(?:(?:lat|latitude|خط\s*العرض)\s*[:=：]?\s*)?-?\d{1,3}\.\d+\s*°?\s*[NnSs]?\s*[,،;]\s*(?:(?:lng|lon|long|longitude|خط\s*الطول)\s*[:=：]?\s*)?-?\d{1,3}\.\d+\s*°?\s*[EeWw]?\s*\)?/gi;

const COORDINATE_LABEL_REGEX =
  /(?:الإحداثيات|الاحداثيات|coordinates|coords)\s*[:：]?/gi;

export function containsCoordinates(text?: string | null): boolean {
  if (!text || !text.trim()) return false;
  COORDINATE_PAIR_REGEX.lastIndex = 0;
  COMMA_COORDINATE_REGEX.lastIndex = 0;
  return COORDINATE_PAIR_REGEX.test(text) || COMMA_COORDINATE_REGEX.test(text);
}

export function cleanAddressText(text?: string | null): string | null {
  if (text == null) return null;
  let cleaned = String(text).trim();
  if (!cleaned) return null;
  cleaned = cleaned.replace(PLACEHOLDER_LOCATION_REGEX, '').trim();
  cleaned = cleaned.replace(COORDINATE_PAIR_REGEX, '').trim();
  cleaned = cleaned.replace(COMMA_COORDINATE_REGEX, '').trim();
  cleaned = cleaned.replace(COORDINATE_LABEL_REGEX, '').trim();
  cleaned = cleaned.replace(/^[\s,،\-–—()]+|[\s,،\-–—()]+$/g, '').trim();
  return cleaned.length > 0 ? cleaned : null;
}
