/**
 * Contents of a `data:` address (an image pasted in a whiteboard, a diagram exported by draw.io),
 * decoded here: reading it with fetch() is refused by the security policy (connect-src 'self').
 */
export function dataUrlBytes(dataUrl: string): Uint8Array<ArrayBuffer> {
  const comma = dataUrl.indexOf(',');
  const meta = dataUrl.slice(0, comma);
  const payload = dataUrl.slice(comma + 1);
  if (!/;base64$/i.test(meta) && meta.startsWith('data:'))
    return new TextEncoder().encode(decodeURIComponent(payload)) as Uint8Array<ArrayBuffer>;
  const binary = atob(payload);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** The same contents as a Blob, with the type named by the address. */
export function dataUrlBlob(dataUrl: string): Blob {
  const type = /^data:([^;,]+)/.exec(dataUrl)?.[1] ?? 'application/octet-stream';
  return new Blob([dataUrlBytes(dataUrl)], { type });
}
