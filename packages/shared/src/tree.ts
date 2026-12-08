import { comparePositions } from './position';

export interface TreeItem {
  id: string;
  parentId: string | null;
  position: string;
  title?: string;
  /** "title": the children of this item are listed alphabetically instead of by position. */
  childrenOrder?: 'manual' | 'title';
}

export type TreeNode<T extends TreeItem> = T & { children: TreeNode<T>[] };

const collator = new Intl.Collator('fr', { sensitivity: 'base', numeric: true });

/** Alphabetical order of titles (accents and case ignored, "2" before "10"); untitled last. */
export function compareTitles(a: string | undefined, b: string | undefined): number {
  const x = a?.trim() ?? '';
  const y = b?.trim() ?? '';
  if (!x || !y) return x ? -1 : y ? 1 : 0;
  return collator.compare(x, y);
}

/** Children of a page in display order: by position, or alphabetical when `order` is "title". */
export function sortChildren<T extends TreeItem>(items: T[], order?: 'manual' | 'title'): T[] {
  return items.sort((a, b) =>
    order === 'title'
      ? compareTitles(a.title, b.title) || comparePositions(a.position, b.position)
      : comparePositions(a.position, b.position),
  );
}

/** Builds an ordered tree from a flat list; orphans (parent not visible) become roots. */
export function buildTree<T extends TreeItem>(items: readonly T[]): TreeNode<T>[] {
  const nodes = new Map<string, TreeNode<T>>();
  for (const item of items) nodes.set(item.id, { ...item, children: [] });
  const roots: TreeNode<T>[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: TreeNode<T>[], order?: 'manual' | 'title') => {
    sortChildren(list, order);
    for (const n of list) sort(n.children, n.childrenOrder);
  };
  sort(roots);
  return roots;
}
