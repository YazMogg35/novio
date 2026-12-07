import { useQuery } from '@tanstack/react-query';
import { CornerUpLeft } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api } from '@/lib/api';
import { PageIcon } from './page-icon';

/** "N backlinks" toggle under the page title, listing the pages that link here. */
export function Backlinks({ pageId, workspaceId }: { pageId: string; workspaceId: string }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const backlinks = useQuery({
    queryKey: ['backlinks', pageId],
    queryFn: () => api.pages.backlinks(pageId),
  });
  const count = backlinks.data?.length ?? 0;
  if (count === 0) return null;
  return (
    <div className="mt-2 text-sm print:hidden">
      <button
        className="flex items-center gap-1.5 rounded-md px-1.5 py-1 text-muted-foreground hover:bg-muted"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <CornerUpLeft className="size-4" />
        {t('backlinks.count', { count })}
      </button>
      {open && (
        <ul className="ml-2 mt-1 space-y-0.5 border-l pl-3">
          {backlinks.data!.map((b) => (
            <li key={b.id}>
              <Link
                to={`/w/${workspaceId}/p/${b.id}`}
                className="flex items-center gap-1.5 rounded px-1.5 py-1 hover:bg-muted"
              >
                <PageIcon icon={b.icon} className="size-4" />
                <span className="truncate">{b.title || t('common.untitled')}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
