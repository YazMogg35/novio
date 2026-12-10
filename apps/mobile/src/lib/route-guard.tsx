import { Redirect, useLocalSearchParams } from 'expo-router';
import type { ComponentType } from 'react';
import { isPageId } from './logic';

/**
 * Screens opened with a page id in their address (also reachable by a link into the app): anything
 * that is not an id goes back home, so the value never ends up as is in a request to the server.
 */
export function withPageId<P extends object>(Screen: ComponentType<P>) {
  return function PageIdGuard(props: P) {
    const { id } = useLocalSearchParams<{ id?: string }>();
    return isPageId(id) ? <Screen {...props} /> : <Redirect href="/" />;
  };
}
