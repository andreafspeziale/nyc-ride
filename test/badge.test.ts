import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'bun:test';
import manifest from '../extension/manifest.json';
import { loadRuntime } from './fixtures/runtime';

type Sender = { frameId?: number; tab?: { id?: number }; url?: string };
type WorkerMessageListener = (
  message: unknown,
  sender: Sender,
  reply: (response: unknown) => void,
) => unknown;

function captureMessageListener() {
  let listener: WorkerMessageListener | undefined;
  return {
    addListener(callback: WorkerMessageListener) {
      listener = callback;
    },
    invoke(...args: Parameters<WorkerMessageListener>) {
      assert.ok(listener);
      return listener(...args);
    },
  };
}

async function loadWorker(chrome: Record<string, unknown>) {
  return loadRuntime('background', { chrome, URL });
}

const extension = join(import.meta.dir, '../extension');

test('a toolbar click toggles only its tab and the badge follows the reported state', async () => {
  const badges = new Map<number, string>();
  const backgrounds = new Map<number, string>();
  const textColors = new Map<number, string>();
  const titles = new Map<number, string>();
  const messages = captureMessageListener();
  let onClick: ((tab: { id?: number }) => void) | undefined;
  const toggleRequests = new Map<number, string>();
  await loadWorker({
    storage: {
      local: {
        async setAccessLevel() {},
        async get() {
          return {};
        },
        async set() {},
      },
    },
    runtime: { getManifest: () => manifest, onMessage: messages },
    tabs: {
      sendMessage: async (tabId: number, message: string) =>
        toggleRequests.set(tabId, message),
    },
    action: {
      onClicked: {
        addListener(listener: (tab: { id?: number }) => void) {
          onClick = listener;
        },
      },
      setBadgeBackgroundColor: async ({
        tabId,
        color,
      }: {
        tabId: number;
        color: string;
      }) => backgrounds.set(tabId, color),
      setBadgeTextColor: async ({
        tabId,
        color,
      }: {
        tabId: number;
        color: string;
      }) => textColors.set(tabId, color),
      setBadgeText: async ({ tabId, text }: { tabId: number; text: string }) =>
        badges.set(tabId, text),
      setTitle: async ({ tabId, title }: { tabId: number; title: string }) =>
        titles.set(tabId, title),
    },
  });

  assert.ok(onClick);
  await onClick({ id: 2 });

  assert.deepEqual(toggleRequests, new Map([[2, 'nyc-ride:toggle']]));
  assert.equal(badges.size, 0);

  const sender: Sender = {
    frameId: 0,
    tab: { id: 2 },
    url: 'https://bikenyc.netlify.app/',
  };
  await messages.invoke('ignored', sender, () => {});
  await messages.invoke(
    { type: 'nyc-ride:state', active: true },
    { ...sender, frameId: 2, tab: { id: 1 } },
    () => {},
  );
  await messages.invoke(
    { type: 'nyc-ride:state', active: true },
    { ...sender, url: 'https://example.com/', tab: { id: 1 } },
    () => {},
  );
  await messages.invoke(
    { type: 'nyc-ride:state', active: true },
    sender,
    () => {},
  );

  assert.equal(badges.get(2), 'ON');
  assert.equal(backgrounds.get(2), '#5F6368');
  assert.equal(textColors.get(2), '#FFFFFF');
  assert.match(titles.get(2) ?? '', /turn off/);
  assert.equal(badges.has(1), false);

  await messages.invoke(
    { type: 'nyc-ride:state', active: false },
    sender,
    () => {},
  );

  assert.equal(badges.get(2), '');
  assert.equal(titles.get(2), manifest.action.default_title);
  assert.match(manifest.action.default_title, /Off/);
});

test('the worker writes progress only for a valid top-level game sender and replies asynchronously', async () => {
  const writes: Record<string, unknown>[] = [];
  const messages = captureMessageListener();
  const chrome = {
    storage: {
      local: {
        async setAccessLevel() {},
        async get() {
          return {};
        },
        async set(items: Record<string, unknown>) {
          writes.push(items);
        },
      },
    },
    runtime: { getManifest: () => manifest, onMessage: messages },
    action: { onClicked: { addListener() {} } },
  };
  await loadWorker(chrome);
  const progress = {
    type: 'nyc-ride:sync-progress',
    mapId: 'test-map',
    coverage: { 0: [[0, 10]] },
  };
  const sender: Sender = {
    frameId: 0,
    tab: { id: 1 },
    url: 'https://bikenyc.netlify.app/?ride=1',
  };
  const unexpectedReply = () =>
    assert.fail('Rejected progress request replied');

  assert.equal(
    messages.invoke(
      progress,
      { ...sender, url: 'https://example.com/' },
      unexpectedReply,
    ),
    undefined,
  );
  assert.equal(
    messages.invoke(progress, { ...sender, frameId: 1 }, unexpectedReply),
    undefined,
  );
  assert.equal(
    messages.invoke({ ...progress, legacy: [] }, sender, unexpectedReply),
    undefined,
  );
  assert.deepEqual(writes, []);

  const reply = await new Promise<unknown>((resolve) =>
    assert.equal(messages.invoke(progress, sender, resolve), true),
  );

  assert.deepEqual(structuredClone(reply), { coverage: progress.coverage });
  const writtenKeys = Object.keys(writes[0] ?? {});
  assert.deepEqual(writtenKeys, [
    'nyc-ride:coverage:v2:https://bikenyc.netlify.app:test-map',
  ]);
});

test('Chrome has native-size icons for the toolbar, extension menu, and settings', () => {
  assert.ok(manifest.action.default_icon['48'], 'high-density menu icon');
  assert.ok(manifest.icons?.['48'], 'extensions settings icon');
  assert.ok(manifest.icons?.['128'], 'high-resolution extension icon');
  assert.ok(manifest.icons);

  for (const icons of [manifest.action.default_icon, manifest.icons]) {
    for (const [size, file] of Object.entries(icons)) {
      const png = readFileSync(join(extension, file));
      assert.equal(png.readUInt32BE(16), Number(size), `${file} width`);
      assert.equal(png.readUInt32BE(20), Number(size), `${file} height`);
    }
  }
});
