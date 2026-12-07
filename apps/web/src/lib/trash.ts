import { toast } from 'sonner';
import i18n from '@/i18n';

/**
 * Moves a page to the trash (with its sub-pages) and offers to undo. `leave` runs when the page
 * shown on screen was part of what went to the trash.
 */
export function trashWithUndo(
  mutations: {
    trash: { mutate: (id: string, opts?: { onSuccess?: () => void }) => void };
    restore: { mutate: (id: string) => void };
  },
  pageId: string,
  opts: { leave?: () => void; title?: string } = {},
) {
  mutations.trash.mutate(pageId, {
    onSuccess: () => {
      opts.leave?.();
      toast.success(i18n.t('trash.moved', { title: opts.title || i18n.t('common.untitled') }), {
        action: { label: i18n.t('trash.undo'), onClick: () => mutations.restore.mutate(pageId) },
      });
    },
  });
}
