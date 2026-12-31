import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { test } from 'bun:test';
import { loadRuntime, onDetail } from '../../test/fixtures/runtime';

interface ProgressMessage {
  coverage?: Record<string, unknown>;
  legacy?: Record<string, unknown>;
  [key: string]: unknown;
}

interface ProgressStatus {
  ridden: number;
  explored: number;
  canSave: boolean;
}

test('progress starts only after activation and a failed flush can be retried without losing a trip', async () => {
  const document = new EventTarget();
  const requests: ProgressMessage[] = [];
  const reports: ProgressStatus[] = [];
  let fail = false;
  const runtime = {
    async sendMessage(message: ProgressMessage) {
      requests.push(structuredClone(message));
      if (fail) throw new Error('Cannot reach service worker');
      return { coverage: message.coverage ?? message.legacy };
    },
  };
  onDetail<ProgressStatus>(document, 'nyc-ride:progress-status', (detail) =>
    reports.push(structuredClone(detail)),
  );
  const { createNycProgressClient } = await loadRuntime<
    typeof import('./progress-client')
  >(
    'exploration/progress-client',
    {
      document,
      CustomEvent,
      chrome: { runtime },
      localStorage: { getItem: () => '{"0":[[20,40]]}' },
    },
    'cjs',
  );
  const progress = createNycProgressClient();
  const send = (detail: unknown) =>
    document.dispatchEvent(new CustomEvent('nyc-ride:progress', { detail }));
  const sample = (x: number, time: number) =>
    send({
      type: 'sample',
      value: {
        x,
        z: 0,
        time,
        road: { edge: 0, from: 0, to: 1, length: 50, s: x },
      },
    });

  send({ type: 'start', mapId: 'test-map' });
  await settle();

  assert.equal(requests.length, 0);

  progress.enable();
  send({ type: 'start', mapId: 'test-map' });
  await settle();
  sample(0, 0);
  sample(5, 200);
  fail = true;
  send({ type: 'flush' });
  await settle();

  assert.deepEqual(reports.at(-1), { ridden: 5, explored: 25, canSave: false });

  fail = false;
  send({ type: 'flush' });
  await settle();

  assert.deepEqual(requests.at(-1)?.coverage, {
    0: [
      [0, 5],
      [20, 40],
    ],
  });
  assert.deepEqual(reports.at(-1), { ridden: 5, explored: 25, canSave: true });

  progress.disable();
  sample(6, 300);
  send({ type: 'flush' });
  await settle();

  assert.equal(requests.length, 3);
  assert.deepEqual(reports.at(-1), { ridden: 5, explored: 25, canSave: true });
});
