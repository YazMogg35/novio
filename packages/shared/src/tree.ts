import { comparePositions } from './position';

export interface TreeItem {
  id: string;
  parentId: string | null;
  position: string;
}

export type TreeNode<T extends TreeItem> = T & { children: TreeNode<T>[] };

/** Builds an ordered tree from a flat list; orphans (parent not visible) become roots. */
export function buildTree<T extends TreeItem>(items: readonly T[]): TreeNode<T>[] {
  const nodes = new Map<string, TreeNode<T>>();
  for (const item of items) nodes.set(item.id, { ...item, children: [] });
  const roots: TreeNode<T>[] = [];
  for (const node of nodes.values()) {
    const parent = node.parentId ? nodes.get(node.parentId) : undefined;
    (parent ? parent.children : roots).push(node);
  }
  const sort = (list: TreeNode<T>[]) => {
    list.sort((a, b) => comparePositions(a.position, b.position));
    for (const n of list) sort(n.children);
  };
  sort(roots);
  return roots;
}
