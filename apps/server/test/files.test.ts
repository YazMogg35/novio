import { describe, expect, it } from 'vitest';
import type { FileInfo, StorageUsage } from '@novio/shared';
import { bearer, registerUser, setupTestApp } from './helpers';

const env = setupTestApp({ MAX_UPLOAD_MB: '1' });

function multipart(filename: string, content: Buffer, mime: string) {
  const boundary = '----novio-test';
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`,
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return {
    payload: body,
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

describe('files', () => {
  it('uploads, serves via signed URL and rejects bad signatures', async () => {
    const user = await registerUser(env);
    const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const { payload, headers } = multipart('logo.png', png, 'image/png');
    const res = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/files`,
      payload,
      headers: { ...headers, ...bearer(user) },
    });
    expect(res.statusCode).toBe(201);
    const file = res.json<FileInfo>();
    expect(file).toMatchObject({ filename: 'logo.png', mime: 'image/png', size: png.length });

    const content = await env.app.inject({ method: 'GET', url: file.url });
    expect(content.statusCode).toBe(200);
    expect(content.rawPayload.equals(png)).toBe(true);
    expect(content.headers['content-disposition']).toContain('inline');
    expect(content.headers['content-security-policy']).toContain('sandbox');

    const tampered = await env.app.inject({
      method: 'GET',
      url: file.url.replace(/sig=.{4}/, 'sig=AAAA'),
    });
    expect(tampered.statusCode).toBe(403);

    // Metadata requires membership: a user of another workspace cannot read it.
    await env.app.inject({
      method: 'PATCH',
      url: '/api/admin/settings',
      headers: bearer(user),
      payload: { registrationMode: 'open' },
    });
    const stranger = await registerUser(env);
    const meta = await env.app.inject({
      method: 'GET',
      url: `/api/files/${file.id}`,
      headers: bearer(stranger),
    });
    expect(meta.statusCode).toBe(404);
  });

  it('serves HTML/SVG as attachments and enforces the size limit', async () => {
    const user = await registerUser(env);
    const svg = multipart('x.svg', Buffer.from('<svg onload="alert(1)"/>'), 'image/svg+xml');
    const res = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/files`,
      payload: svg.payload,
      headers: { ...svg.headers, ...bearer(user) },
    });
    const content = await env.app.inject({ method: 'GET', url: res.json<FileInfo>().url });
    expect(content.headers['content-disposition']).toContain('attachment');

    const big = multipart('big.bin', Buffer.alloc(1024 * 1024 + 10), 'application/octet-stream');
    const tooBig = await env.app.inject({
      method: 'POST',
      url: `/api/workspaces/${user.workspaceId}/files`,
      payload: big.payload,
      headers: { ...big.headers, ...bearer(user) },
    });
    expect(tooBig.statusCode).toBe(413);
  });

  it('reports the storage used by the workspace', async () => {
    const user = await registerUser(env);
    const upload = async (name: string, data: Buffer, mime: string) => {
      const { payload, headers } = multipart(name, data, mime);
      await env.app.inject({
        method: 'POST',
        url: `/api/workspaces/${user.workspaceId}/files`,
        payload,
        headers: { ...headers, ...bearer(user) },
      });
    };
    await upload('a.png', Buffer.alloc(300, 1), 'image/png');
    await upload('b.png', Buffer.alloc(200, 1), 'image/png');
    await upload('c.pdf', Buffer.alloc(1000, 1), 'application/pdf');
    const res = await env.app.inject({
      method: 'GET',
      url: `/api/workspaces/${user.workspaceId}/storage`,
      headers: bearer(user),
    });
    const usage = res.json<StorageUsage>();
    expect(usage).toMatchObject({ totalBytes: 1500, fileCount: 3 });
    expect(usage.byKind.find((k) => k.kind === 'image')).toEqual({
      kind: 'image',
      bytes: 500,
      count: 2,
    });
    expect(usage.largest.map((f) => f.filename)).toEqual(['c.pdf', 'a.png', 'b.png']);
  });
});
