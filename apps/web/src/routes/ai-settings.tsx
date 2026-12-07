import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { AiFeature, AiFeatureConfig, AiProvider, AiSettings } from '@novio/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Field } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { api, errorMessage } from '@/lib/api';

const MODEL_SUGGESTIONS = [
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'mistral-large-latest',
  'mistral-small-latest',
  'mistral-embed',
  'whisper-1',
  'gpt-4o-transcribe',
  'gpt-4o-mini-transcribe',
  'Systran/faster-whisper-small',
  'text-embedding-3-small',
  'nomic-embed-text',
  'llama3.1',
];
const FEATURES: AiFeature[] = ['write', 'chat', 'embed', 'transcribe'];
const select = 'h-9 w-full rounded-md border border-input bg-background px-2 text-sm';

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <h2 className="text-base font-semibold">{title}</h2>
      <div className="mt-4 border-t pt-4">{children}</div>
    </section>
  );
}

export function AiSettingsSection() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const settings = useQuery({ queryKey: ['admin-ai'], queryFn: () => api.ai.admin.settings() });
  const providers = useQuery({
    queryKey: ['admin-ai-providers'],
    queryFn: () => api.ai.admin.providers(),
  });
  const [draft, setDraft] = useState<AiSettings | null>(null);
  useEffect(() => {
    if (settings.data) {
      const { enabled, features, monthlyTokenLimit } = settings.data;
      setDraft({ enabled, features, monthlyTokenLimit });
    }
  }, [settings.data]);

  const save = useMutation({
    mutationFn: (body: AiSettings) => api.ai.admin.saveSettings(body),
    onSuccess: () => {
      toast.success(t('settings.saved'));
      void qc.invalidateQueries({ queryKey: ['admin-ai'] });
      void qc.invalidateQueries({ queryKey: ['ai-status'] });
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const reindex = useMutation({
    mutationFn: () => api.ai.admin.reindex(),
    onSuccess: () => toast.success(t('ai.admin.reindexStarted')),
  });

  if (!settings.data || !draft) return null;
  const setFeature = (f: AiFeature, value: AiFeatureConfig | null) =>
    setDraft({ ...draft, features: { ...draft.features, [f]: value } });

  return (
    <>
      <Section title={t('ai.admin.title')}>
        {!settings.data.allowedByServer && (
          <p role="alert" className="mb-3 rounded-md bg-muted px-3 py-2 text-sm">
            {t('ai.admin.serverDisabled')}
          </p>
        )}
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={draft.enabled}
            disabled={!settings.data.allowedByServer}
            onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })}
          />
          {t('ai.admin.enabled')}
        </label>
      </Section>

      <ProvidersSection providers={providers.data ?? []} />

      <Section title={t('ai.admin.features')}>
        <div className="space-y-5">
          {FEATURES.map((f) => (
            <FeatureEditor
              key={f}
              feature={f}
              value={draft.features[f] ?? null}
              providers={providers.data ?? []}
              onChange={(v) => setFeature(f, v)}
            />
          ))}
          <Field id="ai-quota" label={t('ai.admin.quota')}>
            <Input
              id="ai-quota"
              type="number"
              min={0}
              step={1000}
              value={draft.monthlyTokenLimit}
              onChange={(e) =>
                setDraft({ ...draft, monthlyTokenLimit: Math.max(0, Number(e.target.value) || 0) })
              }
            />
          </Field>
          <Button onClick={() => save.mutate(draft)} disabled={save.isPending}>
            {t('ai.admin.save')}
          </Button>
        </div>
      </Section>

      <Section title={t('ai.admin.index', settings.data.index)}>
        <Button
          variant="secondary"
          onClick={() => reindex.mutate()}
          disabled={!settings.data.enabled || !settings.data.features.embed}
        >
          {t('ai.admin.reindex')}
        </Button>
      </Section>

      <UsageSection />
    </>
  );
}

function FeatureEditor({
  feature,
  value,
  providers,
  onChange,
}: {
  feature: AiFeature;
  value: AiFeatureConfig | null;
  providers: AiProvider[];
  onChange: (v: AiFeatureConfig | null) => void;
}) {
  const { t } = useTranslation();
  const [testing, setTesting] = useState(false);
  // Anthropic offers neither embeddings nor speech to text.
  const eligible = providers.filter(
    (p) => (feature !== 'embed' && feature !== 'transcribe') || p.kind === 'openai',
  );
  const perMinute = feature === 'transcribe';
  // Suggestions: the models the chosen provider offers (fixed list when it cannot be read).
  const models = useQuery({
    queryKey: ['admin-ai-models', value?.providerId],
    queryFn: () => api.ai.admin.providerModels(value!.providerId),
    enabled: Boolean(value?.providerId),
    staleTime: 5 * 60_000,
  });
  const listId = `ai-models-${feature}`;
  const suggestions = models.data?.models.length ? models.data.models : MODEL_SUGGESTIONS;
  const test = async () => {
    if (!value) return;
    setTesting(true);
    try {
      const res = await api.ai.admin.test({
        providerId: value.providerId,
        model: value.model,
        type: feature === 'embed' ? 'embed' : feature === 'transcribe' ? 'transcribe' : 'generate',
      });
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setTesting(false);
    }
  };
  const price = (key: 'inputPrice' | 'outputPrice', raw: string) =>
    value && onChange({ ...value, [key]: raw === '' ? null : Math.max(0, Number(raw)) });

  return (
    <fieldset className="rounded-lg border p-3" data-testid={`ai-feature-${feature}`}>
      <legend className="px-1 text-sm font-medium">{t(`ai.admin.feature_${feature}`)}</legend>
      <div className="grid gap-2 sm:grid-cols-2">
        <select
          className={select}
          aria-label={`${t(`ai.admin.feature_${feature}`)} — ${t('ai.admin.providers')}`}
          value={value?.providerId ?? ''}
          onChange={(e) =>
            onChange(
              e.target.value
                ? {
                    providerId: e.target.value,
                    model: value?.model ?? '',
                    inputPrice: null,
                    outputPrice: null,
                  }
                : null,
            )
          }
        >
          <option value="">{t('ai.admin.none')}</option>
          {eligible.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <Input
          list={listId}
          aria-label={`${t(`ai.admin.feature_${feature}`)} — ${t('ai.admin.model')}`}
          placeholder={t('ai.admin.model')}
          disabled={!value}
          value={value?.model ?? ''}
          onChange={(e) => value && onChange({ ...value, model: e.target.value })}
        />
        <datalist id={listId}>
          {suggestions.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
      </div>
      {models.data?.error && (
        <p className="mt-1 text-xs text-muted-foreground">
          {t('ai.admin.modelsError', { error: models.data.error })}
        </p>
      )}
      {value && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="text-xs text-muted-foreground">
            {perMinute ? t('ai.admin.pricePerMinute') : t('ai.admin.priceIn')}
            <Input
              type="number"
              min={0}
              step="0.01"
              className="mt-1 w-32"
              value={value.inputPrice ?? ''}
              onChange={(e) => price('inputPrice', e.target.value)}
            />
          </label>
          {!perMinute && (
            <label className="text-xs text-muted-foreground">
              {t('ai.admin.priceOut')}
              <Input
                type="number"
                min={0}
                step="0.01"
                className="mt-1 w-32"
                value={value.outputPrice ?? ''}
                onChange={(e) => price('outputPrice', e.target.value)}
              />
            </label>
          )}
          <Button
            size="sm"
            variant="secondary"
            onClick={() => void test()}
            disabled={!value.model || testing}
          >
            {t('ai.admin.test')}
          </Button>
        </div>
      )}
      {feature === 'embed' && (
        <p className="mt-2 text-xs text-muted-foreground">{t('ai.admin.embedAnthropic')}</p>
      )}
      {feature === 'transcribe' && (
        <p className="mt-2 text-xs text-muted-foreground">{t('ai.admin.transcribeHint')}</p>
      )}
    </fieldset>
  );
}

function ProvidersSection({ providers }: { providers: AiProvider[] }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editing, setEditing] = useState<AiProvider | 'new' | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['admin-ai-providers'] });
  const remove = useMutation({
    mutationFn: (id: string) => api.ai.admin.deleteProvider(id),
    onSuccess: refresh,
    onError: (err) => toast.error(errorMessage(err)),
  });
  return (
    <Section title={t('ai.admin.providers')}>
      {providers.length === 0 && (
        <p className="mb-2 text-sm text-muted-foreground">{t('ai.admin.noProviders')}</p>
      )}
      <ul className="divide-y">
        {providers.map((p) => (
          <li key={p.id} className="flex items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">{p.name}</p>
              <p className="truncate text-xs text-muted-foreground">
                {p.kind === 'anthropic' ? 'Anthropic' : 'OpenAI'} ·{' '}
                {p.baseUrl ?? t('ai.admin.officialApi')} · {p.hasKey ? '🔑' : '—'}
              </p>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setEditing(p)}>
              {t('settings.rename')}
            </Button>
            <Button
              size="icon"
              variant="ghost"
              aria-label={t('common.delete')}
              onClick={() => remove.mutate(p.id)}
            >
              <Trash2 />
            </Button>
          </li>
        ))}
      </ul>
      {editing ? (
        <ProviderForm
          provider={editing === 'new' ? null : editing}
          onDone={() => (setEditing(null), void refresh())}
        />
      ) : (
        <Button variant="secondary" className="mt-2" onClick={() => setEditing('new')}>
          <Plus /> {t('ai.admin.addProvider')}
        </Button>
      )}
    </Section>
  );
}

function ProviderForm({ provider, onDone }: { provider: AiProvider | null; onDone: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState(provider?.name ?? '');
  const [kind, setKind] = useState<'openai' | 'anthropic'>(provider?.kind ?? 'openai');
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      const body = { name, kind, baseUrl: baseUrl.trim() || null, ...(apiKey ? { apiKey } : {}) };
      if (provider) await api.ai.admin.updateProvider(provider.id, body);
      else await api.ai.admin.createProvider(body);
      onDone();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  };
  return (
    <form
      onSubmit={submit}
      className="mt-3 space-y-3 rounded-lg border p-3"
      aria-label={provider ? t('ai.admin.editProvider') : t('ai.admin.addProvider')}
    >
      <Field id="ai-p-name" label={t('ai.admin.name')}>
        <Input id="ai-p-name" required value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field id="ai-p-kind" label={t('ai.admin.kind')}>
        <select
          id="ai-p-kind"
          className={select}
          value={kind}
          onChange={(e) => setKind(e.target.value as typeof kind)}
        >
          <option value="openai">{t('ai.admin.kindOpenai')}</option>
          <option value="anthropic">{t('ai.admin.kindAnthropic')}</option>
        </select>
      </Field>
      <Field id="ai-p-url" label={t('ai.admin.baseUrl')} hint={t('ai.admin.baseUrlHint')}>
        <Input
          id="ai-p-url"
          type="url"
          value={baseUrl}
          onChange={(e) => setBaseUrl(e.target.value)}
        />
      </Field>
      <Field id="ai-p-key" label={t('ai.admin.apiKey')} hint={t('ai.admin.apiKeyHint')}>
        <Input
          id="ai-p-key"
          type="password"
          autoComplete="off"
          placeholder={provider?.hasKey ? t('ai.admin.apiKeyKeep') : ''}
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
        />
      </Field>
      <div className="flex gap-2">
        <Button type="submit">{t('common.save')}</Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t('common.cancel')}
        </Button>
      </div>
    </form>
  );
}

function UsageSection() {
  const { t } = useTranslation();
  const usage = useQuery({ queryKey: ['admin-ai-usage'], queryFn: () => api.ai.admin.usage() });
  if (!usage.data) return null;
  const fmt = (n: number) => n.toLocaleString();
  return (
    <Section title={t('ai.admin.usage', { month: usage.data.month })}>
      {usage.data.rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('ai.admin.noUsage')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-xs text-muted-foreground">
              <tr>
                <th className="py-1 pr-3 font-medium">{t('ai.admin.user')}</th>
                <th className="py-1 pr-3 text-right font-medium">{t('ai.admin.tokensIn')}</th>
                <th className="py-1 pr-3 text-right font-medium">{t('ai.admin.tokensOut')}</th>
                <th className="py-1 pr-3 text-right font-medium">{t('ai.admin.cost')}</th>
                <th className="py-1 text-right font-medium">{t('ai.admin.calls')}</th>
              </tr>
            </thead>
            <tbody className="divide-y">
              {usage.data.rows.map((r) => (
                <tr key={r.userId ?? 'system'}>
                  <td className="py-1.5 pr-3">{r.name}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{fmt(r.inputTokens)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{fmt(r.outputTokens)}</td>
                  <td className="py-1.5 pr-3 text-right tabular-nums">{r.cost.toFixed(4)}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.calls}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
