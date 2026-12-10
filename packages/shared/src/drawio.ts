/**
 * Texts of a draw.io diagram (shapes, arrows, containers), kept with the "draw.io diagram" block
 * so that search and AI see them. Works on the XML of a diagram model (`<mxGraphModel>…`); a
 * compressed diagram is inflated first by the caller (see the web block).
 */

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const decode = (value: string) =>
  value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
    if (code[0] === '#') {
      const n =
        code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : Number(code.slice(1));
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : entity;
    }
    return ENTITIES[code.toLowerCase()] ?? entity;
  });

/** Plain text of a label: labels may hold HTML (formatted text), as an XML attribute. */
function labelText(raw: string): string {
  const html = decode(raw);
  return decode(
    html
      .replace(/<br\s*\/?>/gi, ' ')
      .replace(/<\/(div|p|li)>/gi, ' ')
      .replace(/<[^>]*>/g, ''),
  )
    .replace(/\s+/g, ' ')
    .trim();
}

/** Labels of a diagram model, in document order, without repeats. */
export function drawioLabels(modelXml: string): string[] {
  const labels: string[] = [];
  const seen = new Set<string>();
  const cells = /<(?:mxCell|UserObject|object)\b[^>]*>/g;
  for (const [tag] of modelXml.matchAll(cells)) {
    for (const [, , raw] of tag.matchAll(/\s(value|label)="([^"]*)"/g)) {
      const text = labelText(raw ?? '');
      if (text && !seen.has(text)) {
        seen.add(text);
        labels.push(text);
      }
    }
  }
  return labels;
}

/** Most text kept for one diagram (search and AI only need its words). */
export const DRAWIO_TEXT_MAX = 10_000;
