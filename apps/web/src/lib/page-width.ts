import type { PageWidth, UserPreferences } from '@novio/shared';

export const PAGE_WIDTHS: PageWidth[] = ['normal', 'wide', 'full'];

/** The reader's default width (Settings › Editor; the former switch meant full width). */
export function defaultWidth(editor: UserPreferences['editor']): PageWidth {
  return editor?.width ?? (editor?.fullWidth ? 'full' : 'normal');
}

/** Width of a page: its own setting, otherwise the reader's default. */
export function pageWidthOf(
  page: { width?: PageWidth | null; fullWidth: boolean },
  editor: UserPreferences['editor'],
): PageWidth {
  return page.width ?? (page.fullWidth ? 'full' : defaultWidth(editor));
}

/** Maximum width of the page column; `roomy` when comments or a database sit beside the text. */
export function pageWidthClass(width: PageWidth, roomy = false): string {
  if (width === 'full') return 'max-w-none';
  if (width === 'wide') return roomy ? 'max-w-[1540px]' : 'max-w-[1220px]';
  return roomy ? 'max-w-[1220px]' : 'max-w-[900px]';
}
