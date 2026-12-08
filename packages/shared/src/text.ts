/**
 * Unix line endings: Windows clipboards and files end lines with CRLF, on which BlockNote's
 * Markdown parser misses code fences and most lists.
 */
export function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n?/g, '\n');
}
