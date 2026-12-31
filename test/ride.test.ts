import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { loadRuntime, onDetail } from './fixtures/runtime';

test('tracks distance on the live HUD without painting an exploration trail, and pauses on toggle', async () => {
  const states: boolean[] = [];
  const timers = new Set<() => void>();
  const strokes: string[] = [];
  const saves: unknown[] = [];
  const at = { x: 0, y: 0, z: 0 };
  let hudReady = false;
  let now = 0;
  const drawingContext = {
    strokeStyle: '',
    getTransform: () => ({ a: 1, e: 0, f: 0 }),
    resetTransform() {},
    clearRect() {},
    setTransform() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    stroke() {
      strokes.push(this.strokeStyle);
    },
  };
  const fakeElement = (context: typeof drawingContext | null) =>
    Object.assign(new EventTarget(), {
      style: {},
      textContent: '',
      remove() {},
      setAttribute() {},
      removeAttribute() {},
      append() {},
      replaceChildren() {},
      getContext: () => context,
    });
  type FakeElement = ReturnType<typeof fakeElement>;
  const minimap = (context: typeof drawingContext | null) => {
    const stats = new Set<FakeElement>();
    const layers = new Set<FakeElement>();
    const insert = (elements: Set<FakeElement>, element: FakeElement) => {
      elements.add(element);
      element.remove = () => elements.delete(element);
    };
    const line = {
      append: (...elements: FakeElement[]) =>
        elements.forEach((element) => insert(stats, element)),
    };
    const canvas = {
      style: { transform: '' },
      after: (element: FakeElement) => insert(layers, element),
      closest: () => ({ querySelector: () => line }),
      getContext: () => context,
    };
    return { stats, layers, canvas };
  };
  const loading = minimap(null);
  const live = minimap(drawingContext);
  live.canvas.style.transform = 'scale(1)';
  const document = Object.assign(new EventTarget(), {
    querySelector: () => loading.canvas,
    createElement: () => fakeElement(drawingContext),
  });
  onDetail<boolean>(document, 'nyc-ride:state', (detail) =>
    states.push(detail),
  );
  const window = {
    navigator: {},
    __fw: {
      ready: true,
      ctx: {
        ui: { querySelector: () => (hudReady ? live.canvas : null) },
        world: {
          graph: {
            edges: [
              {
                index: 0,
                from: 0,
                to: 1,
                length: 100,
                width: 10,
                points: [0, 0, 0, 100, 0, 0],
              },
            ],
            nodes: [],
            nearest(
              x: number,
              _z: number,
              _radius: number,
              hit: Record<string, number>,
            ) {
              Object.assign(hit, { edge: 0, s: x, distance: 0, y: 0 });
              return true;
            },
            within(_x: number, _z: number, _radius: number, ids: number[]) {
              ids[0] = 0;
              return 1;
            },
            at(
              _index: number,
              s: number,
              _offset: number,
              hit: Record<string, number>,
            ) {
              Object.assign(hit, { x: s, z: 0 });
            },
          },
        },
        rider: { state: 'riding', at, yaw: 0 },
        clock: {},
        bus: { on() {} },
      },
    },
    __fwFiles: { 'world/city-123.bin': ['', 'test-map'] },
    setInterval(callback: () => void) {
      timers.add(callback);
      return callback;
    },
    clearInterval(callback: () => void) {
      timers.delete(callback);
    },
    setTimeout() {},
    clearTimeout() {},
    addEventListener() {},
  };
  const page = {
    window,
    document,
    Event,
    CustomEvent,
    performance: { now: () => now },
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
  };
  let onChromeMessage: ((message: unknown) => void) | undefined;
  const runtime = {
    onMessage: {
      addListener(listener: (message: unknown) => void) {
        onChromeMessage = listener;
      },
    },
    async sendMessage(message: { coverage?: unknown; [key: string]: unknown }) {
      if (message.coverage) saves.push(structuredClone(message.coverage));
      return { coverage: message.coverage ?? {} };
    },
  };
  await loadRuntime('badge-bridge', {
    window,
    document,
    Event,
    CustomEvent,
    localStorage: { getItem: () => null },
    chrome: { runtime },
  });
  await loadRuntime('index', page);
  assert.ok(onChromeMessage);
  const sendChromeMessage = onChromeMessage;
  const toggle = () => sendChromeMessage('nyc-ride:toggle');
  const tick = (time: number, x: number) => {
    now = time;
    at.x = x;
    for (const callback of [...timers]) callback();
  };

  hudReady = true;
  tick(0, 0);

  assert.equal(live.stats.size, 0);
  assert.deepEqual(states, []);

  hudReady = false;
  toggle();
  tick(100, 0);

  assert.equal(loading.stats.size, 0);
  assert.equal(loading.layers.size, 0);
  assert.deepEqual(states, []);

  hudReady = true;
  tick(200, 0);
  tick(400, 6);

  const ridingStatus = [...live.stats][0];
  assert.ok(ridingStatus);
  assert.equal(ridingStatus.textContent, '6 m ridden · 6 m explored');
  assert.deepEqual(strokes, []);
  assert.deepEqual(states, [true]);

  toggle();
  tick(600, 12);

  assert.equal(live.stats.size, 0);
  assert.equal(live.layers.size, 0);
  assert.deepEqual(states, [true, false]);
  assert.deepEqual(saves, [{ 0: [[0, 6]] }]);

  toggle();
  tick(800, 15);

  const resumedStatus = [...live.stats][0];
  assert.ok(resumedStatus);
  assert.equal(resumedStatus.textContent, '9 m ridden · 9 m explored');
  assert.deepEqual(states, [true, false, true]);
  assert.equal(live.layers.size, 1);
});
