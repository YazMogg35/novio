import { describe, expect, it } from 'vitest';
import { syncState } from './sync-status';

const doc = (status: 'connecting' | 'connected' | 'disconnected', unsynced = 0) => ({
  status,
  unsynced,
});

describe('syncState', () => {
  it('is synced once the server acknowledged everything', () => {
    expect(syncState({ server: 'connected', docs: [doc('connected')] }, true, 0)).toBe('synced');
  });

  it('is syncing while page edits or other changes are not acknowledged', () => {
    expect(syncState({ server: 'connected', docs: [doc('connected', 2)] }, true, 0)).toBe(
      'syncing',
    );
    expect(syncState({ server: 'connected', docs: [] }, true, 1)).toBe('syncing');
  });

  it('is connecting while the server or a document is (re)connecting', () => {
    expect(syncState({ server: 'connecting', docs: [] }, true, 0)).toBe('connecting');
    expect(syncState({ server: 'connected', docs: [doc('disconnected')] }, true, 0)).toBe(
      'connecting',
    );
  });

  it('is offline without network or when the server cannot be reached', () => {
    expect(syncState({ server: 'connected', docs: [doc('connected', 1)] }, false, 0)).toBe(
      'offline',
    );
    expect(syncState({ server: 'disconnected', docs: [] }, true, 0)).toBe('offline');
  });
});
