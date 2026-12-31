import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { GroundPosition } from '../common/geometry';
import type { RoadEdge, StreetGraph } from '../navigation/roads';
import { findNycGame } from './game';

test('the game adapter waits for the real HUD and samples only an active ride', () => {
  const line = {};
  const road: RoadEdge = {
    index: 0,
    from: 0,
    to: 1,
    width: 12,
    length: 50,
    bikes: true,
    points: [],
  };
  const graph: StreetGraph = {
    edges: [road],
    nodes: [],
    within: () => 0,
    at: () => {},
    nearest(x, _z, _range, hit, predicate) {
      if (!predicate(road)) return false;
      Object.assign(hit, { edge: 0, s: x, distance: 0, y: 0 });
      return true;
    },
  };
  const interrupts = new Map<string, () => void>();
  let nativeContext: { getTransform(): void } | null = null;
  const source = {
    closest: (_selector: string) => ({
      querySelector: (_selector: string) => line,
    }),
    getContext: (_contextId: string) => nativeContext,
  };
  let hudMounted = false;
  const ui = {
    querySelector: (_selector: string) => (hudMounted ? source : null),
  };
  const page = {
    __fwFiles: { 'world/city-123.bin': ['', 'test-map'] },
    __fw: {
      ready: false,
      ctx: {
        world: { graph },
        rider: {
          state: 'riding',
          at: { x: 12, z: 7, y: 0 } satisfies GroundPosition,
          yaw: 0,
        },
        clock: { paused: false },
        bus: {
          on: (event: string, callback: () => void) =>
            interrupts.set(event, callback),
        },
        ui,
      },
    },
  };

  assert.equal(findNycGame(page), null);
  hudMounted = true;
  assert.equal(findNycGame(page), null);

  nativeContext = { getTransform() {} };
  const game = findNycGame(page);
  assert.ok(game);

  assert.equal(game.line, line);
  assert.equal(game.mapId, 'test-map');
  assert.equal(game.sample(25, false), null);
  page.__fw.ready = true;
  assert.equal(game.sample(30, true), null);
  assert.deepEqual(structuredClone(game.sample(30, false)), {
    x: 12,
    z: 7,
    time: 30,
    road: { edge: 0, s: 12, from: 0, to: 1, length: 50 },
  });

  page.__fw.ctx.clock.paused = true;
  assert.equal(game.sample(40, false), null);
  let interrupted = false;
  game.onRideInterrupt(() => {
    interrupted = true;
  });
  const mapPick = interrupts.get('map.pick');
  assert.ok(mapPick);
  mapPick();
  assert.equal(interrupted, true);
});
