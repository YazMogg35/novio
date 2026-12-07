import { and, eq, gte, sql } from 'drizzle-orm';
import { aiProviders, aiUsage, instanceSettings } from '@novio/db';
import type { AiFeature, AiFeatureConfig, AiSettings } from '@novio/shared';
import type { AppContext } from '../context';
import { AppError } from '../lib/errors';
import { estimateCost, priceFor } from './pricing';
import { AiProviderError, createProvider, type AiProvider } from './providers';

const KEY = 'ai';
const DEFAULTS: AiSettings = {
  enabled: false,
  features: { write: null, chat: null, embed: null, transcribe: null },
  monthlyTokenLimit: 0,
};

export async function getAiSettings(ctx: AppContext): Promise<AiSettings> {
  const [row] = await ctx.db.select().from(instanceSettings).where(eq(instanceSettings.key, KEY));
  const stored = (row?.value ?? {}) as Partial<AiSettings>;
  return {
    ...DEFAULTS,
    ...stored,
    features: { ...DEFAULTS.features, ...(stored.features ?? {}) },
    enabled: ctx.config.AI_ENABLED && Boolean(stored.enabled),
  };
}

export async function saveAiSettings(ctx: AppContext, settings: AiSettings) {
  await ctx.db
    .insert(instanceSettings)
    .values({ key: KEY, value: settings })
    .onConflictDoUpdate({
      target: instanceSettings.key,
      set: { value: settings, updatedAt: new Date() },
    });
}

export interface ResolvedFeature {
  config: AiFeatureConfig;
  provider: AiProvider;
}

/** Provider + model configured for a feature; null when AI or the feature is off. */
export async function resolveFeature(
  ctx: AppContext,
  feature: AiFeature,
  settings?: AiSettings,
): Promise<ResolvedFeature | null> {
  const s = settings ?? (await getAiSettings(ctx));
  const config = s.enabled ? (s.features[feature] ?? null) : null;
  if (!config) return null;
  const [row] = await ctx.db
    .select()
    .from(aiProviders)
    .where(eq(aiProviders.id, config.providerId));
  if (!row || !row.enabled) return null;
  const provider = createProvider({
    kind: row.kind === 'anthropic' ? 'anthropic' : 'openai',
    baseUrl: row.baseUrl,
    apiKey: row.apiKeyEnc ? ctx.secrets.decrypt(row.apiKeyEnc) : null,
  });
  return { config, provider };
}

export function requireFeature<T>(feature: T | null): T {
  if (!feature)
    throw new AppError(
      404,
      'AI_DISABLED',
      "L'intelligence artificielle n'est pas activée sur ce serveur",
    );
  return feature;
}

const monthStart = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

export async function tokensUsedThisMonth(ctx: AppContext, userId: string): Promise<number> {
  const [row] = await ctx.db
    .select({
      total: sql<number>`coalesce(sum(${aiUsage.inputTokens} + ${aiUsage.outputTokens}), 0)::int`,
    })
    .from(aiUsage)
    .where(and(eq(aiUsage.userId, userId), gte(aiUsage.createdAt, monthStart())));
  return row?.total ?? 0;
}

export async function assertQuota(ctx: AppContext, userId: string, settings: AiSettings) {
  if (settings.monthlyTokenLimit <= 0) return;
  if ((await tokensUsedThisMonth(ctx, userId)) >= settings.monthlyTokenLimit) {
    throw new AppError(
      429,
      'AI_QUOTA_EXCEEDED',
      'Quota mensuel d’IA atteint. Il sera réinitialisé le mois prochain.',
    );
  }
}

export async function recordUsage(
  ctx: AppContext,
  entry: {
    userId: string | null;
    workspaceId: string | null;
    feature: string;
    config: AiFeatureConfig;
    model?: string;
    inputTokens: number;
    outputTokens: number;
    /** Cost computed by the caller (e.g. per minute of audio). */
    cost?: number;
  },
) {
  const model = entry.model ?? entry.config.model;
  const price = priceFor(entry.config.model, {
    input: entry.config.inputPrice ?? undefined,
    output: entry.config.outputPrice ?? undefined,
  });
  await ctx.db.insert(aiUsage).values({
    userId: entry.userId,
    workspaceId: entry.workspaceId,
    providerId: entry.config.providerId,
    model,
    feature: entry.feature,
    inputTokens: entry.inputTokens,
    outputTokens: entry.outputTokens,
    costEstimate: (
      entry.cost ?? estimateCost(price, entry.inputTokens, entry.outputTokens)
    ).toFixed(6),
  });
}

export const providerErrorToApp = (err: unknown): AppError =>
  err instanceof AiProviderError
    ? new AppError(
        err.code === 'REFUSED' ? 422 : 502,
        err.code === 'REFUSED' ? 'AI_REFUSED' : 'AI_PROVIDER_ERROR',
        err.message,
      )
    : new AppError(502, 'AI_PROVIDER_ERROR', 'Le fournisseur d’IA ne répond pas');
