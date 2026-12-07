// OpenAI-compatible mock used by the end-to-end tests (no dependencies, no network access).
import { createServer } from 'node:http';

const embedding = (text) => {
  const v = new Array(26).fill(0);
  for (const ch of text.toLowerCase().normalize('NFD')) {
    const i = ch.charCodeAt(0) - 97;
    if (i >= 0 && i < 26) v[i] += 1;
  }
  const norm = Math.sqrt(v.reduce((n, x) => n + x * x, 0)) || 1;
  return v.map((x) => x / norm);
};

const answerFor = (messages) => {
  const prompt = JSON.stringify(messages);
  if (prompt.includes('<transcription>'))
    return [
      '# Point devis\n\n## Résumé\n\nLe devis est prêt.\n\n',
      '## Tâches\n\n- [ ] Marie : envoyer le devis',
    ];
  if (prompt.includes('<extraits>'))
    return ["D'après vos notes, ", "l'ordre du jour est dans la page indiquée [1]."];
  if (prompt.includes('Corrige')) return ['Texte ', 'corrigé par l’IA.'];
  return ['Paragraphe ', 'rédigé par l’IA.'];
};

createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  if (req.url?.endsWith('/models')) {
    res.setHeader('content-type', 'application/json');
    const ids = ['mock-chat', 'mock-embed', 'mock-writer', 'whisper-1'];
    res.end(JSON.stringify({ object: 'list', data: ids.map((id) => ({ id })) }));
    return;
  }
  if (req.url?.endsWith('/audio/transcriptions')) {
    // Multipart upload of the recording: a fixed transcript.
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        text: 'Bonjour à tous. Marie envoie le devis demain.',
        duration: 4,
        segments: [
          { start: 0, end: 1.5, text: ' Bonjour à tous.' },
          { start: 1.5, end: 4, text: ' Marie envoie le devis demain.' },
        ],
      }),
    );
    return;
  }
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
  if (req.url?.endsWith('/embeddings')) {
    const input = Array.isArray(body.input) ? body.input : [body.input];
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        data: input.map((t, index) => ({ index, embedding: embedding(t) })),
        usage: { prompt_tokens: 10 },
      }),
    );
    return;
  }
  if (req.url?.endsWith('/chat/completions')) {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const text of answerFor(body.messages)) {
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 50));
    }
    res.write(
      `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 100, completion_tokens: 10 } })}\n\n`,
    );
    res.end('data: [DONE]\n\n');
    return;
  }
  res.statusCode = 404;
  res.end('{}');
}).listen(8080, () => console.log('mock LLM on :8080'));
