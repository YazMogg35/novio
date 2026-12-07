import { useQuery } from '@tanstack/react-query';
import type { Page } from '@novio/shared';
import { useRef, useState, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { api, errorMessage } from '@/lib/api';
import { usePageMutations } from '@/lib/queries';

/** Pick and upload an image, then set it as the page cover. */
export function useCoverUpload(page: Page) {
  const { update } = usePageMutations(page.workspaceId);
  const input = useRef<HTMLInputElement>(null);
  const element = (
    <input
      ref={input}
      type="file"
      accept="image/png,image/jpeg,image/webp,image/gif,image/avif"
      className="hidden"
      onChange={async (e) => {
        const file = e.target.files?.[0];
        e.target.value = '';
        if (!file) return;
        try {
          const uploaded = await api.files.upload(page.workspaceId, file, file.name, page.id);
          update.mutate({ id: page.id, body: { coverFileId: uploaded.id, coverOffset: 50 } });
        } catch (err) {
          toast.error(errorMessage(err));
        }
      }}
    />
  );
  return { open: () => input.current?.click(), element };
}

export function PageCover({ page, canEdit }: { page: Page; canEdit: boolean }) {
  const { t } = useTranslation();
  const { update } = usePageMutations(page.workspaceId);
  const upload = useCoverUpload(page);
  const [repositioning, setRepositioning] = useState(false);
  const [offset, setOffset] = useState(page.coverOffset);
  const drag = useRef<{ y: number; start: number } | null>(null);
  const file = useQuery({
    queryKey: ['file', page.coverFileId],
    queryFn: () => api.files.get(page.coverFileId!),
    enabled: Boolean(page.coverFileId),
    staleTime: 30 * 60_000,
  });
  if (!page.coverFileId) return null;

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const height = e.currentTarget.clientHeight;
    const delta = ((e.clientY - drag.current.y) / height) * 100;
    setOffset(Math.min(100, Math.max(0, drag.current.start - delta)));
  };

  return (
    <div
      className="group/cover relative h-[30vh] max-h-80 min-h-40 w-full select-none overflow-hidden bg-muted"
      onPointerDown={(e) => {
        if (!repositioning) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { y: e.clientY, start: offset };
      }}
      onPointerMove={onPointerMove}
      onPointerUp={() => (drag.current = null)}
      style={{ cursor: repositioning ? 'ns-resize' : undefined }}
    >
      {file.data && (
        <img
          src={file.data.url}
          alt=""
          draggable={false}
          className="size-full object-cover"
          style={{ objectPosition: `center ${repositioning ? offset : page.coverOffset}%` }}
        />
      )}
      {canEdit && (
        <div
          className="absolute bottom-3 right-3 flex gap-1 opacity-0 transition-opacity group-hover/cover:opacity-100 has-[:focus-visible]:opacity-100 data-[active=true]:opacity-100"
          data-active={repositioning}
        >
          {upload.element}
          {repositioning ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => setRepositioning(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  update.mutate({ id: page.id, body: { coverOffset: offset } });
                  setRepositioning(false);
                }}
              >
                {t('cover.savePosition')}
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="secondary" onClick={upload.open}>
                {t('cover.change')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setOffset(page.coverOffset);
                  setRepositioning(true);
                }}
              >
                {t('cover.reposition')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => update.mutate({ id: page.id, body: { coverFileId: null } })}
              >
                {t('cover.remove')}
              </Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
