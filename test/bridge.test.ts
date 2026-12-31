import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { loadRuntime, onDetail } from './fixtures/runtime';

interface BridgeRuntime {
  onMessage: { addListener(listener: (message: unknown) => void): void };
  sendMessage(message: { type: string }): Promise<unknown>;
}

test('only toolbar activation relays page requests and a missing HUD can be retried', async () => {
  const document = new EventTarget();
  const requests: string[] = [];
  const toggles: boolean[] = [];
  let onChromeMessage: ((message: unknown) => void) | undefined;
  let timeout: (() => void) | undefined;
  const runtime: BridgeRuntime = {
    onMessage: {
      addListener: (callback) => {
        onChromeMessage = callback;
      },
    },
    async sendMessage(message) {
      requests.push(message.type);
      return [];
    },
  };
  const window = Object.assign(new EventTarget(), {
    setTimeout(callback: () => void) {
      timeout = callback;
      return 0;
    },
    clearTimeout() {
      timeout = undefined;
    },
  });
  onDetail<boolean>(document, 'nyc-ride:toggle', (detail) =>
    toggles.push(detail),
  );
  await loadRuntime('badge-bridge', {
    chrome: { runtime },
    CustomEvent,
    document,
    window,
  });
  const page = (type: string, detail: unknown) =>
    document.dispatchEvent(new CustomEvent(`nyc-ride:${type}`, { detail }));
  const search = { id: 1, query: '90 Bedford Street' };

  page('state', true);
  page('find-address', search);

  assert.deepEqual(requests, []);

  assert.ok(onChromeMessage);
  onChromeMessage('nyc-ride:toggle');
  page('find-address', { ...search, id: 'invalid' });
  page('find-address', search);
  assert.ok(timeout);
  timeout();
  page('find-address', search);

  assert.deepEqual(requests, [
    'nyc-ride:get-debug-logging',
    'nyc-ride:find-address',
  ]);
  assert.deepEqual(toggles, [true, false]);

  onChromeMessage('nyc-ride:toggle');
  page('state', true);

  assert.deepEqual(toggles, [true, false, true]);
  assert.deepEqual(requests, [
    'nyc-ride:get-debug-logging',
    'nyc-ride:find-address',
    'nyc-ride:get-debug-logging',
    'nyc-ride:state',
  ]);
  assert.equal(timeout, undefined);
});
