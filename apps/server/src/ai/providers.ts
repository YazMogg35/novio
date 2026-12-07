import Anthropic from '@anthropic-ai/sdk';

/* Provider abstraction: streamed text generation + embeddings, behind one interface. */

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface GenerateRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens?: number;
  signal?: AbortSignal;
}

export type GenerateEvent =
  | { type: 'text'; text: string }
  | { type: 'usage'; inputTokens: number; outputTokens: number; model: string };

export class AiProviderError extends Error {
  constructor(
    message: string,
    readonly code: 'REFUSED' | 'PROVIDER_ERROR' | 'NOT_SUPPORTED' = 'PROVIDER_ERROR',
  ) {
    super(message);
  }
}

export interface TranscriptSegment {
  /** Seconds from the start of the audio. */
  start: number;
  end: number;
  text: string;
}

export interface Transcription {
  text: string;
  /** Timed segments when the service provides them (Whisper "verbose_json"). */
  segments: TranscriptSegment[];
  /** Duration of the audio in seconds, when known. */
  duration: number | null;
}

export interface AiProvider {
  generate(req: GenerateRequest): AsyncIterable<GenerateEvent>;
  /** Speech to text (OpenAI-compatible /audio/transcriptions). */
  transcribe(
    audio: Uint8Array,
    filename: string,
    model: string,
    opts?: { language?: string; prompt?: string; signal?: AbortSignal },
  ): Promise<Transcription>;
  embed(
    texts: string[],
    model: string,
    signal?: AbortSignal,
  ): Promise<{ vectors: number[][]; inputTokens: number }>;
  /** Ids of the models the provider offers (shown as suggestions in the admin settings). */
  listModels(signal?: AbortSignal): Promise<string[]>;
}

export interface ProviderConfig {
  kind: 'openai' | 'anthropic';
  baseUrl: string | null;
  apiKey: string | null;
}

// ------------------------------------------------------------------ OpenAI-compatible

/**
 * Any server implementing the OpenAI Chat Completions / Embeddings HTTP API (OpenAI, Mistral,
 * OpenRouter, Ollama, LM Studio, vLLM…). Uses plain HTTP: no vendor SDK.
 */
export class OpenAICompatibleProvider implements AiProvider {
  private readonly base: string;

  constructor(private readonly config: ProviderConfig) {
    this.base = (config.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, '');
  }

  private headers() {
    return {
      'content-type': 'application/json',
      ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
    };
  }

  private async fail(res: Response): Promise<never> {
    let detail = '';
    try {
      const body = (await res.json()) as { error?: { message?: string } | string };
      detail = typeof body.error === 'string' ? body.error : (body.error?.message ?? '');
    } catch {
      /* not JSON */
    }
    throw new AiProviderError(
      `Le fournisseur a répondu ${res.status}${detail ? ` : ${detail}` : ''}`,
    );
  }

  async *generate(req: GenerateRequest): AsyncIterable<GenerateEvent> {
    const res = await fetch(`${this.base}/chat/completions`, {
      method: 'POST',
      headers: this.headers(),
      signal: req.signal,
      body: JSON.stringify({
        model: req.model,
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'system', content: req.system }, ...req.messages],
      }),
    });
    if (!res.ok || !res.body) await this.fail(res);
    let inputTokens = 0;
    let outputTokens = 0;
    let buffer = '';
    const decoder = new TextDecoder();
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      buffer += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') continue;
        let event: {
          choices?: { delta?: { content?: string | null } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number };
          error?: { message?: string };
        };
        try {
          event = JSON.parse(data);
        } catch {
          continue;
        }
        if (event.error) throw new AiProviderError(event.error.message ?? 'Erreur du fournisseur');
        const text = event.choices?.[0]?.delta?.content;
        if (text) yield { type: 'text', text };
        if (event.usage) {
          inputTokens = event.usage.prompt_tokens ?? inputTokens;
          outputTokens = event.usage.completion_tokens ?? outputTokens;
        }
      }
    }
    yield { type: 'usage', inputTokens, outputTokens, model: req.model };
  }

  async listModels(signal?: AbortSignal) {
    const res = await fetch(`${this.base}/models`, { headers: this.headers(), signal });
    if (!res.ok) await this.fail(res);
    const body = (await res.json()) as { data?: { id?: unknown }[] };
    return (body.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => typeof id === 'string')
      .sort((a, b) => a.localeCompare(b));
  }

  async embed(texts: string[], model: string, signal?: AbortSignal) {
    const res = await fetch(`${this.base}/embeddings`, {
      method: 'POST',
      headers: this.headers(),
      signal,
      body: JSON.stringify({ model, input: texts }),
    });
    if (!res.ok) await this.fail(res);
    const body = (await res.json()) as {
      data: { index: number; embedding: number[] }[];
      usage?: { prompt_tokens?: number };
    };
    const vectors = [...body.data].sort((a, b) => a.index - b.index).map((d) => d.embedding);
    return { vectors, inputTokens: body.usage?.prompt_tokens ?? 0 };
  }

  async transcribe(
    audio: Uint8Array,
    filename: string,
    model: string,
    opts: { language?: string; prompt?: string; signal?: AbortSignal } = {},
  ): Promise<Transcription> {
    // Timed segments ("verbose_json") when the model supports them, plain JSON otherwise
    // (e.g. gpt-4o-transcribe).
    for (const format of ['verbose_json', 'json'] as const) {
      const form = new FormData();
      form.append('file', new Blob([audio as Uint8Array<ArrayBuffer>]), filename);
      form.append('model', model);
      form.append('response_format', format);
      if (opts.language) form.append('language', opts.language);
      if (opts.prompt) form.append('prompt', opts.prompt);
      const res = await fetch(`${this.base}/audio/transcriptions`, {
        method: 'POST',
        headers: this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {},
        body: form,
        signal: opts.signal,
      });
      if (!res.ok) {
        if (format === 'verbose_json' && res.status === 400) continue;
        await this.fail(res);
      }
      const body = (await res.json()) as {
        text?: string;
        duration?: number;
        segments?: { start: number; end: number; text: string }[];
      };
      return {
        text: (body.text ?? '').trim(),
        segments: (body.segments ?? []).map((seg) => ({
          start: seg.start,
          end: seg.end,
          text: seg.text.trim(),
        })),
        duration: typeof body.duration === 'number' ? body.duration : null,
      };
    }
    throw new AiProviderError('Transcription impossible');
  }
}

// ------------------------------------------------------------------ Anthropic

/** Models for which the server-side refusal fallback ("fallbacks": "default") is offered. */
const FALLBACK_MODELS = new Set([
  'claude-fable-5-1',
  'claude-opus-5-5',
  'claude-opus-5',
  'claude-sonnet-5-5',
]);

/** Claude through the official Anthropic SDK (Messages API, streamed). */
export class AnthropicProvider implements AiProvider {
  private readonly client: Anthropic;
  /** Server-side fallbacks are a Claude API feature: only used against the official endpoint. */
  private readonly officialEndpoint: boolean;

  constructor(config: ProviderConfig) {
    this.officialEndpoint = !config.baseUrl;
    this.client = new Anthropic({
      apiKey: config.apiKey ?? undefined,
      baseURL: config.baseUrl ?? undefined,
      maxRetries: 2,
    });
  }

  async *generate(req: GenerateRequest): AsyncIterable<GenerateEvent> {
    const params = {
      model: req.model,
      // Streaming: generous ceiling, the model stops when done.
      max_tokens: req.maxTokens ?? 16000,
      system: req.system,
      messages: req.messages,
    };
    try {
      const stream =
        this.officialEndpoint && FALLBACK_MODELS.has(req.model)
          ? this.client.beta.messages.stream(
              { ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
              { signal: req.signal },
            )
          : this.client.messages.stream(params, { signal: req.signal });
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'text', text: event.delta.text };
        }
      }
      const message = await stream.finalMessage();
      if (message.stop_reason === 'refusal') {
        throw new AiProviderError('Le modèle a refusé de traiter cette demande.', 'REFUSED');
      }
      const usage = message.usage;
      yield {
        type: 'usage',
        inputTokens:
          usage.input_tokens +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
        model: message.model,
      };
    } catch (err) {
      if (err instanceof AiProviderError) throw err;
      if (err instanceof Anthropic.APIUserAbortError) throw err;
      if (err instanceof Anthropic.AuthenticationError)
        throw new AiProviderError('Clé API Anthropic invalide');
      if (err instanceof Anthropic.RateLimitError)
        throw new AiProviderError('Limite de débit Anthropic atteinte, réessayez plus tard');
      if (err instanceof Anthropic.APIError)
        throw new AiProviderError(`Erreur Anthropic ${err.status ?? ''} : ${err.message}`);
      throw err;
    }
  }

  async listModels(signal?: AbortSignal) {
    const ids: string[] = [];
    try {
      for await (const model of this.client.models.list({ limit: 100 }, { signal })) {
        ids.push(model.id);
      }
    } catch (err) {
      if (err instanceof Anthropic.AuthenticationError)
        throw new AiProviderError('Clé API Anthropic invalide');
      if (err instanceof Anthropic.APIError)
        throw new AiProviderError(`Erreur Anthropic ${err.status ?? ''} : ${err.message}`);
      throw err;
    }
    return ids;
  }

  async transcribe(): Promise<never> {
    throw new AiProviderError(
      'Anthropic ne transcrit pas l’audio : choisissez un fournisseur compatible OpenAI (OpenAI, Whisper auto-hébergé…).',
      'NOT_SUPPORTED',
    );
  }

  async embed(): Promise<never> {
    throw new AiProviderError(
      "Anthropic ne propose pas de modèle d'embeddings : choisissez un fournisseur compatible OpenAI (OpenAI, Mistral, Ollama…) pour la recherche sémantique.",
      'NOT_SUPPORTED',
    );
  }
}

export function createProvider(config: ProviderConfig): AiProvider {
  return config.kind === 'anthropic'
    ? new AnthropicProvider(config)
    : new OpenAICompatibleProvider(config);
}
