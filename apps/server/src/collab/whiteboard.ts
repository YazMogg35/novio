import {
  WHITEBOARD_ELEMENTS,
  WHITEBOARD_FILES,
  isEmbeddedContent,
  type WhiteboardFile,
} from '@novio/shared';
import { Doc as YDoc } from 'yjs';
import type * as Y from 'yjs';

type Element = { version?: number; isDeleted?: boolean } & Record<string, unknown>;

const nonce = () => Math.floor(Math.random() * 2 ** 31);

/**
 * Copies the whiteboard of `source` into a fresh document (public copy): what is visible only.
 * Erased elements stay in the document (flagged deleted, for the merge between editors) and must
 * not be published; neither are images that no visible element shows any more.
 */
export function copyWhiteboard(source: Y.Doc, target: Y.Doc) {
  const elements = target.getMap<Element>(WHITEBOARD_ELEMENTS);
  const shown = new Set<unknown>();
  source.getMap<Element>(WHITEBOARD_ELEMENTS).forEach((element, key) => {
    if (element.isDeleted || isEmbeddedContent(element)) return;
    elements.set(key, element);
    if (element.fileId) shown.add(element.fileId);
  });
  const files = target.getMap(WHITEBOARD_FILES);
  source.getMap(WHITEBOARD_FILES).forEach((file, key) => {
    if (shown.has(key)) files.set(key, file);
  });
}

/**
 * Restores the whiteboard of a version into the live document. Elements get a higher version than
 * the live ones, otherwise open editors would keep their own (newer) copy; elements created since
 * the version are marked deleted, which open editors apply like any other change.
 */
export function restoreWhiteboard(snapshot: Y.Doc, live: Y.Doc) {
  const from = snapshot.getMap<Element>(WHITEBOARD_ELEMENTS);
  const to = live.getMap<Element>(WHITEBOARD_ELEMENTS);
  const bump = (key: string) =>
    Math.max(to.get(key)?.version ?? 0, from.get(key)?.version ?? 0) + 1;
  to.forEach((current, key) => {
    if (!from.has(key) && !current.isDeleted)
      to.set(key, { ...current, isDeleted: true, version: bump(key), versionNonce: nonce() });
  });
  from.forEach((element, key) =>
    to.set(key, { ...element, version: bump(key), versionNonce: nonce() }),
  );
  const files = live.getMap(WHITEBOARD_FILES);
  snapshot.getMap(WHITEBOARD_FILES).forEach((value, key) => files.set(key, value));
}

type SceneElement = Element & { id: string; index?: string | null };

/**
 * `.excalidraw` file of a whiteboard (export; opens in excalidraw.com, Obsidian…): its visible
 * elements and the images they show, embedded as data URLs.
 */
export async function whiteboardFile(
  doc: Y.Doc,
  readImage: (fileId: string) => Promise<Buffer | null>,
  source: string,
): Promise<string> {
  const elements = [...doc.getMap<SceneElement>(WHITEBOARD_ELEMENTS).values()]
    .filter((e) => !e.isDeleted && !isEmbeddedContent(e))
    .sort((a, b) =>
      (a.index ?? '') < (b.index ?? '') ? -1 : (a.index ?? '') > (b.index ?? '') ? 1 : 0,
    );
  const files: Record<string, unknown> = {};
  const stored = doc.getMap<WhiteboardFile>(WHITEBOARD_FILES);
  for (const [id, file] of stored.entries()) {
    const novioId = /^\/api\/files\/([0-9a-f-]{36})$/i.exec(file.url)?.[1];
    const bytes = novioId ? await readImage(novioId) : null;
    if (!bytes) continue;
    files[id] = {
      id,
      mimeType: file.mimeType,
      created: file.created,
      dataURL: `data:${file.mimeType};base64,${bytes.toString('base64')}`,
    };
  }
  return JSON.stringify(
    { type: 'excalidraw', version: 2, source, elements, appState: {}, files },
    null,
    2,
  );
}

interface SceneFile {
  mimeType?: string;
  dataURL?: string;
  created?: number;
}

/**
 * Whiteboard document from an `.excalidraw` file (import): its elements, and its images stored as
 * Novio files by `store` (which returns the file id).
 */
export async function whiteboardFromFile(
  json: string,
  store: (data: Uint8Array, name: string) => Promise<string>,
): Promise<Y.Doc> {
  const scene = JSON.parse(json) as {
    type?: unknown;
    elements?: unknown;
    files?: Record<string, SceneFile | null>;
  };
  if (scene.type !== 'excalidraw' || !Array.isArray(scene.elements))
    throw new Error('Fichier Excalidraw invalide');
  const doc = new YDoc();
  const elements = doc.getMap(WHITEBOARD_ELEMENTS);
  doc.transact(() => {
    for (const element of scene.elements as Record<string, unknown>[]) {
      if (
        element &&
        typeof element.id === 'string' &&
        typeof element.type === 'string' &&
        !isEmbeddedContent(element)
      )
        elements.set(element.id, element);
    }
  });
  const files = doc.getMap<WhiteboardFile>(WHITEBOARD_FILES);
  for (const [id, file] of Object.entries(scene.files ?? {})) {
    const match = /^data:(image\/[\w.+-]+);base64,(.+)$/s.exec(file?.dataURL ?? '');
    if (!match) continue;
    const mimeType = match[1]!;
    const extension = mimeType.slice(6).replace('svg+xml', 'svg').replace('jpeg', 'jpg');
    const fileId = await store(
      Buffer.from(match[2]!, 'base64'),
      `dessin-${id.slice(0, 8)}.${extension}`,
    );
    files.set(id, { mimeType, url: `/api/files/${fileId}`, created: file?.created ?? 0 });
  }
  return doc;
}
