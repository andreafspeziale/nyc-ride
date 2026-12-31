import assert from 'node:assert/strict';
import { test } from 'bun:test';
import {
  createNycRideTracker,
  type RideSample,
  type SampleRoad,
} from './tracker';

type RoadSegment = Pick<SampleRoad, 'from' | 'to' | 'length'>;
const roads: readonly RoadSegment[] = [
  { from: 0, to: 1, length: 40 },
  { from: 1, to: 2, length: 30 },
  { from: 3, to: 4, length: 25 },
];
type RoadPosition = Pick<SampleRoad, 'edge' | 's'>;

function sample(
  time: number,
  x: number,
  road: RoadPosition | null = null,
  z = 0,
): RideSample {
  const base = road ? roads[road.edge] : undefined;
  if (road && !base) throw new Error(`Missing road fixture ${road.edge}`);
  return {
    time,
    x,
    z,
    road: road && base ? { ...base, ...road } : null,
  };
}

test('distances follow the bike, not jumps between rides or after a tab goes idle', () => {
  const ride = createNycRideTracker();

  ride.sample(sample(0, 0));
  ride.sample(sample(200, 3, null, 4));
  ride.sample(null);
  ride.sample(sample(300, 100));
  ride.sample(sample(450, 102));
  ride.sample(sample(600, 112));
  ride.sample(sample(1600, 116));
  ride.sample(sample(1800, 119));

  assert.equal(ride.tripMeters, 10);
});

test('partial blocks stay partial, and riding back counts only toward trip distance', () => {
  const ride = createNycRideTracker();

  ride.sample(sample(0, 10, { edge: 0, s: 10 }));
  ride.sample(sample(400, 20, { edge: 0, s: 20 }));
  ride.sample(sample(800, 10, { edge: 0, s: 10 }));

  assert.equal(ride.tripMeters, 20);
  assert.equal(ride.exploredMeters, 10);
  assert.deepEqual(ride.snapshot(), { 0: [[10, 20]] });

  const restored = createNycRideTracker(structuredClone(ride.snapshot()));

  assert.deepEqual(restored.snapshot(), { 0: [[10, 20]] });
  assert.equal(restored.exploredMeters, 10);
  assert.equal(restored.tripMeters, 0);
});

test('a turn fills in the shared junction, but a snap to a different street does not', () => {
  const ride = createNycRideTracker();

  ride.sample(sample(0, 37, { edge: 0, s: 37 }));
  ride.sample(sample(200, 40, { edge: 1, s: 2 }, 2));
  ride.sample(sample(400, 41, { edge: 2, s: 12 }, 2));

  assert.deepEqual(ride.snapshot(), { 0: [[37, 40]], 1: [[0, 2]] });
  assert.equal(ride.exploredMeters, 5);
});

test('overlapping spans merge, leaving gaps untouched', () => {
  const ride = createNycRideTracker({
    0: [
      [2, 8],
      [12, 15],
    ],
  });

  ride.sample(sample(0, 6, { edge: 0, s: 6 }));
  ride.sample(sample(400, 13, { edge: 0, s: 13 }));
  ride.sample(null);
  ride.sample(sample(500, 24, { edge: 0, s: 24 }));
  ride.sample(sample(900, 26, { edge: 0, s: 26 }));

  assert.deepEqual(ride.snapshot(), {
    0: [
      [2, 15],
      [24, 26],
    ],
  });
  assert.equal(ride.exploredMeters, 15);
});
