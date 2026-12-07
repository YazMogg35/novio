// The page editor (BlockNote) built as a single HTML file by apps/web (`pnpm embed`).
import { Asset } from 'expo-asset';
import { File } from 'expo-file-system';

let cached: Promise<string> | null = null;

export function loadEditorHtml(): Promise<string> {
  cached ??= (async () => {
    const asset = Asset.fromModule(require('../../assets/editor/editor.html'));
    await asset.downloadAsync();
    return new File(asset.localUri ?? asset.uri).text();
  })().catch((err: unknown) => {
    cached = null;
    throw err;
  });
  return cached;
}
