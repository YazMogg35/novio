// The page editor (BlockNote) and the whiteboard (Excalidraw), each built as a single HTML file by
// apps/web (`pnpm embed`): the whiteboard is a file of its own so that every other page stays light.
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';

export type EmbedFile = 'editor' | 'whiteboard';

const modules: Record<EmbedFile, number> = {
  editor: require('../../assets/editor/editor.html'),
  whiteboard: require('../../assets/editor/whiteboard.html'),
};
const cached = new Map<EmbedFile, Promise<string>>();

export function loadEditorHtml(file: EmbedFile = 'editor'): Promise<string> {
  let html = cached.get(file);
  if (!html) {
    html = (async () => {
      const asset = Asset.fromModule(modules[file]);
      await asset.downloadAsync();
      return new File(asset.localUri ?? asset.uri).text();
    })().catch((err: unknown) => {
      cached.delete(file);
      throw err;
    });
    cached.set(file, html);
  }
  return html;
}
