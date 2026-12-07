import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';

/** Deterministic toy embedding: letter frequencies (a–z), normalized. Similar texts → close vectors. */
export function toyEmbedding(text: string): number[] {
  const v = new Array(26).fill(0) as number[];
  for (const ch of text.toLowerCase().normalize('NFD')) {
    const i = ch.charCodeAt(0) - 97;
    if (i >= 0 && i < 26) v[i]! += 1;
  }
  const norm = Math.sqrt(v.reduce((n, x) => n + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

const readBody = async (req: IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const raw = Buffer.concat(chunks);
  if ((req.headers['content-type'] ?? '').startsWith('multipart/form-data')) {
    // Text fields of the form (the audio file is only measured).
    const fields: Record<string, unknown> = { bytes: raw.length };
    for (const m of raw.toString('latin1').matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g))
      fields[m[1]!] = m[2];
    return fields;
  }
  return JSON.parse(raw.toString() || '{}') as Record<string, unknown>;
};

export interface MockServer {
  url: string;
  requests: { path: string; headers: IncomingMessage['headers']; body: Record<string, unknown> }[];
  close: () => Promise<void>;
}

async function start(
  handler: (path: string, body: Record<string, unknown>, res: ServerResponse) => void,
): Promise<MockServer> {
  const requests: MockServer['requests'] = [];
  const server: Server = createServer(async (req, res) => {
    const body = await readBody(req);
    requests.push({ path: req.url ?? '', headers: req.headers, body });
    handler(req.url ?? '', body, res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const { port } = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise((r) => server.close(() => r())),
  };
}

/** OpenAI-compatible API: streamed chat completions and embeddings. */
export function startOpenAIMock(
  reply = (_body: Record<string, unknown>) => ['Bonjour', ' le monde'],
) {
  return start((path, body, res) => {
    if (path.endsWith('/models')) {
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          object: 'list',
          data: [{ id: 'whisper-large-v3' }, { id: 'mistral-small' }],
        }),
      );
      return;
    }
    if (path.endsWith('/embeddings')) {
      const input = body.input as string[];
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          data: input.map((t, index) => ({ index, embedding: toyEmbedding(t) })),
          usage: { prompt_tokens: input.join(' ').length },
        }),
      );
      return;
    }
    if (path.endsWith('/audio/transcriptions')) {
      res.setHeader('content-type', 'application/json');
      if (body.model === 'broken') {
        res.statusCode = 500;
        res.end(JSON.stringify({ error: { message: 'modèle indisponible' } }));
        return;
      }
      const segments = [
        { start: 0, end: 1.2, text: ' Bonjour à tous.' },
        { start: 1.2, end: 2.5, text: ' Marie prépare le devis pour vendredi.' },
      ];
      res.end(
        JSON.stringify(
          body.response_format === 'verbose_json'
            ? { text: segments.map((s) => s.text).join(''), duration: 2.5, segments }
            : { text: segments.map((s) => s.text).join('') },
        ),
      );
      return;
    }
    if (path.endsWith('/chat/completions')) {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const text of reply(body))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      res.write(
        `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 120, completion_tokens: 7 } })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
      return;
    }
    res.statusCode = 404;
    res.end('{}');
  });
}

/** Anthropic Messages API (streaming), enough for the official SDK. */
export function startAnthropicMock() {
  return start((path, body, res) => {
    if (!path.startsWith('/v1/messages')) {
      res.statusCode = 404;
      res.end('{}');
      return;
    }
    const prompt = JSON.stringify(body.messages);
    const refused = prompt.includes('REFUSE');
    const send = (event: string, data: unknown) =>
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    send('message_start', {
      type: 'message_start',
      message: {
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 50, output_tokens: 1 },
      },
    });
    send('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    });
    if (!refused) {
      for (const text of ['Texte ', 'amélioré'])
        send('content_block_delta', {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text },
        });
    }
    send('content_block_stop', { type: 'content_block_stop', index: 0 });
    send('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: refused ? 'refusal' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 4 },
    });
    send('message_stop', { type: 'message_stop' });
    res.end();
  });
}

/** Parses the `data:` JSON events of an SSE payload. */
export const parseSse = (payload: string) =>
  payload
    .split('\n\n')
    .map((b) =>
      b
        .split('\n')
        .find((l) => l.startsWith('data: '))
        ?.slice(6),
    )
    .filter((d): d is string => Boolean(d))
    .map((d) => JSON.parse(d) as { type: string; [k: string]: unknown });
