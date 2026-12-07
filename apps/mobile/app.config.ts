// Dynamic part of the Expo config (app.json holds the rest).
//   NOVIO_BUNDLE_ID=fr.example.novio   your own iOS bundle id / Android package (must be unique)
//   NOVIO_IOS_SHARE=0                  no iOS share extension (needed with a free Apple account:
//                                      App Groups are only available to paid developer accounts)
import type { ConfigContext, ExpoConfig } from 'expo/config';

export default ({ config }: ConfigContext): ExpoConfig => {
  const bundleId =
    process.env.NOVIO_BUNDLE_ID?.trim() || config.ios?.bundleIdentifier || 'app.novio.mobile';
  const iosShare = process.env.NOVIO_IOS_SHARE !== '0';
  return {
    ...config,
    name: config.name ?? 'Novio',
    slug: config.slug ?? 'novio',
    ios: { ...config.ios, bundleIdentifier: bundleId },
    android: { ...config.android, package: bundleId },
    plugins: (config.plugins ?? []).map((plugin) =>
      Array.isArray(plugin) && plugin[0] === 'expo-share-intent'
        ? [plugin[0], { ...(plugin[1] as object), disableIOS: !iosShare }]
        : plugin,
    ),
  };
};
