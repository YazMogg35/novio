/** Default prices in USD per million tokens (input / output), overridable per feature. */
const KNOWN_PRICES: Record<string, [number, number]> = {
  'claude-fable-5-1': [10, 50],
  'claude-fable-5': [10, 50],
  'claude-opus-5-5': [4, 20],
  'claude-opus-5': [5, 25],
  'claude-opus-4-8': [5, 25],
  'claude-sonnet-5-5': [2, 10],
  'claude-sonnet-5': [2, 10],
  'claude-haiku-5-5': [0.1, 0.5],
  'claude-haiku-4-5': [1, 5],
};

export interface Price {
  input: number;
  output: number;
}

export function priceFor(model: string, override?: Partial<Price> | null): Price | null {
  if (override?.input !== undefined && override.output !== undefined)
    return { input: override.input, output: override.output };
  const known = KNOWN_PRICES[model];
  return known ? { input: known[0], output: known[1] } : null;
}

export function estimateCost(
  price: Price | null,
  inputTokens: number,
  outputTokens: number,
): number {
  if (!price) return 0;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}

/** Default prices in USD per minute of audio for known transcription models. */
const TRANSCRIPTION_PRICES: Record<string, number> = {
  'whisper-1': 0.006,
  'gpt-4o-transcribe': 0.006,
  'gpt-4o-mini-transcribe': 0.003,
};

/** Cost of transcribing `seconds` of audio (the configured price wins, self-hosted models cost 0). */
export function transcriptionCost(
  model: string,
  seconds: number,
  perMinute?: number | null,
): number {
  const price = perMinute ?? TRANSCRIPTION_PRICES[model] ?? 0;
  return (price * seconds) / 60;
}
