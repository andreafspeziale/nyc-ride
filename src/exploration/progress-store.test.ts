import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { createNycProgressStore } from './progress-store';

type ProgressStorage = Parameters<typeof createNycProgressStore>[0];
const key = 'nyc-ride:coverage:v2:https://bikenyc.netlify.app:test-map';

function memoryStorage(): ProgressStorage {
  const data = new Map<string, unknown>();
  return {
    async get(key) {
      return { [key]: structuredClone(data.get(key)) };
    },
    async set(items) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      for (const [key, value] of Object.entries(items))
        data.set(key, structuredClone(value));
    },
  };
}

test('overlapping tab saves keep both tabs’ progress after restarting the writer', async () => {
  const storage = memoryStorage();
  const save = createNycProgressStore(storage);

  await Promise.all([
    save(key, { coverage: { 0: [[0, 10]] } }),
    save(key, { coverage: { 0: [[40, 50]] } }),
  ]);
  const reloaded = await createNycProgressStore(storage)(key, {});

  assert.deepEqual(structuredClone(reloaded), {
    0: [
      [0, 10],
      [40, 50],
    ],
  });
});

test('keeps later legacy writes from a tab still running the old version', async () => {
  const storage = memoryStorage();
  const save = createNycProgressStore(storage);
  const legacy = { 0: [[20, 30]] };

  await save(key, { legacy });
  const current = await createNycProgressStore(storage)(key, {
    legacy: {
      0: [
        [20, 30],
        [100, 110],
      ],
    },
    coverage: { 0: [[25, 40]] },
  });

  assert.deepEqual(structuredClone(current), {
    0: [
      [20, 40],
      [100, 110],
    ],
  });
  assert.deepEqual(legacy, { 0: [[20, 30]] });
});

test('a failed write does not overwrite saved distance or block the next write', async () => {
  const storage = memoryStorage();
  const save = createNycProgressStore(storage);
  await save(key, { coverage: { 0: [[20, 30]] } });
  const originalSet = storage.set;
  storage.set = async () => {
    storage.set = originalSet;
    throw new Error('Quota exceeded');
  };

  await assert.rejects(
    save(key, { coverage: { 0: [[10, 20]] } }),
    /Quota exceeded/,
  );
  const current = await save(key, { coverage: { 0: [[25, 40]] } });

  assert.deepEqual(structuredClone(current), { 0: [[20, 40]] });
});
