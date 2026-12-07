import type { MovePageBody, PageVisibility } from '@novio/shared';

export type DropZone = 'before' | 'inside' | 'after';

/** Drop zone from the pointer position within a row: top quarter, middle, bottom quarter. */
export function dropZoneFor(offsetY: number, height: number): DropZone {
  if (offsetY < height * 0.25) return 'before';
  if (offsetY > height * 0.75) return 'after';
  return 'inside';
}

export interface DropTarget {
  id: string;
  parentId: string | null;
  visibility: PageVisibility;
  /** Ids of the target's siblings, in display order (including the target). */
  siblings: string[];
}

/** Translates a drop on a row into the body of `POST /api/pages/:id/move`; null if it's a no-op. */
export function moveForDrop(
  draggedId: string,
  target: DropTarget,
  zone: DropZone,
): MovePageBody | null {
  if (draggedId === target.id) return null;
  if (zone === 'inside') return { parentId: target.id };
  const visibility = target.parentId === null ? target.visibility : undefined;
  const siblings = target.siblings.filter((id) => id !== draggedId);
  const index = siblings.indexOf(target.id);
  const afterId = zone === 'after' ? target.id : index > 0 ? siblings[index - 1]! : null;
  return { parentId: target.parentId, afterId, ...(visibility ? { visibility } : {}) };
}

/** True when `candidateId` is `ancestorId` itself or one of its descendants. */
export function isInSubtree(
  ancestorId: string,
  candidateId: string,
  parentOf: (id: string) => string | null | undefined,
): boolean {
  let current: string | null | undefined = candidateId;
  for (let guard = 0; current && guard < 1000; guard++) {
    if (current === ancestorId) return true;
    current = parentOf(current);
  }
  return false;
}
