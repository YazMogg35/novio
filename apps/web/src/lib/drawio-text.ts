import { DRAWIO_TEXT_MAX, drawioLabels } from '@novio/shared';

/** Bytes of a `data:…;base64,` address (fetching it is refused by the security policy). */
export function dataUrlBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const binary = atob(dataUrl.slice(dataUrl.indexOf(',') + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Texts of a saved diagram (`<mxfile>` with one `<diagram>` per page), for search and AI. Pages
 * may be stored compressed (deflate + base64 + URI encoding).
 */
export async function diagramText(mxfile: string): Promise<string> {
  const pages = [...mxfile.matchAll(/<diagram\b[^>]*>([\s\S]*?)<\/diagram>/g)].map((m) => m[1]!);
  const models = await Promise.all(
    (pages.length ? pages : [mxfile]).map(async (page) => {
      if (page.includes('<mxGraphModel')) return page;
      try {
        const stream = new Response(dataUrlBytes(`,${page.trim()}`)).body!.pipeThrough(
          new DecompressionStream('deflate-raw'),
        );
        return decodeURIComponent(await new Response(stream).text());
      } catch {
        return '';
      }
    }),
  );
  return [...new Set(models.flatMap(drawioLabels))].join('\n').slice(0, DRAWIO_TEXT_MAX);
}
