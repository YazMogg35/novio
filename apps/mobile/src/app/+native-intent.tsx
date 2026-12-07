// Links opened by the share extension (expo-share-intent) are handled by the root layout.
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  try {
    return path.includes('dataUrl=') ? '/' : path;
  } catch {
    return '/';
  }
}
