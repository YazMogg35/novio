/** Signed file URLs expire: documents store the stable `/api/files/<id>` path instead. */
const cache = new Map<string, { url: string; until: number }>();
const TTL = 30 * 60_000;

export function rememberFileUrl(fileId: string, url: string) {
  cache.set(fileId, { url, until: Date.now() + TTL });
}

/** BlockNote `resolveFileUrl` turning `/api/files/<id>` into a signed URL (cached). */
export function fileUrlResolver(fetchSigned: (fileId: string) => Promise<{ url: string }>) {
  return async (url: string): Promise<string> => {
    const match = /^\/api\/files\/([0-9a-f-]{36})$/i.exec(url);
    if (!match) return url;
    const id = match[1]!;
    const cached = cache.get(id);
    if (cached && cached.until > Date.now()) return cached.url;
    const { url: signed } = await fetchSigned(id);
    rememberFileUrl(id, signed);
    return signed;
  };
}
