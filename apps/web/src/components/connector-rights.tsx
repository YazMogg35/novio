import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  MCP_CATEGORIES,
  type McpAccess,
  type McpCategory,
  type McpCategoryAccess,
  type McpPermissions,
} from '@novio/shared';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTrigger } from '@/components/ui/dialog';
import { api, errorMessage } from '@/lib/api';
import { useWorkspaces } from '@/lib/queries';

const LEVELS: McpAccess[] = ['none', 'read', 'write'];

/** Rights of one MCP connection: per workspace (and for new ones) and per type of content. */
export function ConnectorRightsDialog({ sessionId, name }: { sessionId: string; name: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const workspaces = useWorkspaces();
  const saved = useQuery({
    queryKey: ['mcp-permissions', sessionId],
    queryFn: () => api.me.mcpPermissions(sessionId),
    enabled: open,
  });
  const [draft, setDraft] = useState<McpPermissions | null>(null);
  useEffect(() => {
    if (open && saved.data) setDraft(saved.data);
  }, [open, saved.data]);
  const save = useMutation({
    mutationFn: (body: McpPermissions) => api.me.setMcpPermissions(sessionId, body),
    onSuccess: (body) => {
      qc.setQueryData(['mcp-permissions', sessionId], body);
      toast.success(t('connectors.rights.saved'));
      setOpen(false);
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const rows: { id: string | null; label: string }[] = [
    ...(workspaces.data ?? [])
      .filter((w) => !w.archivedAt)
      .map((w) => ({ id: w.id, label: w.name })),
    { id: null, label: t('connectors.rights.otherWorkspaces') },
  ];
  const accessOf = (id: string | null): McpCategoryAccess | undefined =>
    draft ? (id ? (draft.workspaces[id] ?? draft.default) : draft.default) : undefined;
  const change = (id: string | null, category: McpCategory, level: McpAccess) =>
    setDraft((d) => {
      if (!d) return d;
      if (!id) return { ...d, default: { ...d.default, [category]: level } };
      const current = d.workspaces[id] ?? d.default;
      return { ...d, workspaces: { ...d.workspaces, [id]: { ...current, [category]: level } } };
    });

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          {t('connectors.rights.open')}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={t('connectors.rights.title', { name })}
        description={t('connectors.rights.hint')}
        className="max-w-2xl"
      >
        {!draft ? (
          <p className="py-6 text-center text-sm text-muted-foreground">{t('common.loading')}</p>
        ) : (
          <div className="max-h-[60vh] space-y-4 overflow-y-auto pr-1">
            {rows.map((row) => {
              const access = accessOf(row.id)!;
              return (
                <fieldset key={row.id ?? 'default'} className="rounded-lg border p-3">
                  <legend className="px-1 text-sm font-medium">{row.label}</legend>
                  {!row.id && (
                    <p className="mb-2 text-xs text-muted-foreground">
                      {t('connectors.rights.otherHint')}
                    </p>
                  )}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    {MCP_CATEGORIES.map((category) => {
                      const id = `mcp-${row.id ?? 'default'}-${category}`;
                      return (
                        <label key={category} htmlFor={id} className="space-y-1 text-xs">
                          <span className="text-muted-foreground">
                            {t(`connectors.rights.category.${category}`)}
                          </span>
                          <select
                            id={id}
                            value={access[category]}
                            onChange={(e) => change(row.id, category, e.target.value as McpAccess)}
                            className="h-8 w-full rounded-md border bg-background px-2 text-sm"
                            data-level={access[category]}
                          >
                            {LEVELS.map((level) => (
                              <option key={level} value={level}>
                                {t(`connectors.rights.level.${level}`)}
                              </option>
                            ))}
                          </select>
                        </label>
                      );
                    })}
                  </div>
                </fieldset>
              );
            })}
          </div>
        )}
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {t('common.cancel')}
          </Button>
          <Button disabled={!draft || save.isPending} onClick={() => draft && save.mutate(draft)}>
            {t('common.save')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
