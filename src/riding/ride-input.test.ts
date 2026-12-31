import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { createRideInput } from './ride-input';

test('holds only the requested keys, then releases them on cancellation', async () => {
  const keys: string[] = [];
  const input = createRideInput((code, pressed) =>
    keys.push(`${code}:${pressed}`),
  );
  const cancel = new AbortController();
  const step = input.step(
    { keys: ['W', 'D'], durationMs: 2500 },
    cancel.signal,
  );
  assert.deepEqual(keys, ['W:true', 'D:true']);
  await assert.rejects(
    input.step({ keys: ['A'], durationMs: 100 }),
    /already in progress/,
  );

  cancel.abort();

  await assert.rejects(step, /interrupted/);
  assert.deepEqual(keys, ['W:true', 'D:true', 'W:false', 'D:false']);
});

test('steers until the measured heading reaches the target across the angle wrap', async () => {
  const keys: string[] = [];
  const input = createRideInput((code, pressed) =>
    keys.push(`${code}:${pressed}`),
  );
  const bike = { yaw: (170 * Math.PI) / 180, speedMps: 2, canRide: true };

  const turn = input.turn({ degrees: 30 }, () => bike);
  assert.deepEqual(keys, ['D:true']);
  bike.yaw = (-155 * Math.PI) / 180;

  assert.deepEqual(await turn, {
    requestedDegrees: 30,
    turnedDegrees: 35,
    ended: 'target',
  });
  assert.deepEqual(keys, ['D:true', 'D:false']);
});

test('rejects turns outside rolling speed and reports the last measured angle when speeding up', async () => {
  const keys: string[] = [];
  const input = createRideInput((code, pressed) =>
    keys.push(`${code}:${pressed}`),
  );
  const bike = { yaw: 0, speedMps: 0.5, canRide: true };

  await assert.rejects(
    input.turn({ degrees: -45 }, () => bike),
    /Roll forward/,
  );
  bike.speedMps = 5;
  await assert.rejects(
    input.turn({ degrees: -45 }, () => bike),
    /Slow down/,
  );
  assert.deepEqual(keys, []);

  bike.speedMps = 2;
  const measured = Promise.withResolvers<void>();
  const turn = input.turn({ degrees: 30 }, () => {
    if (bike.yaw !== 0) measured.resolve();
    return bike;
  });
  await assert.rejects(
    input.step({ keys: ['W'], durationMs: 100 }),
    /already in progress/,
  );
  bike.yaw = (28 * Math.PI) / 180;
  await measured.promise;
  Object.assign(bike, { yaw: (32 * Math.PI) / 180, speedMps: 4.1 });

  assert.deepEqual(await turn, {
    requestedDegrees: 30,
    turnedDegrees: 32,
    ended: 'too-fast',
  });
  assert.deepEqual(keys, ['D:true', 'D:false']);
});

test('moves forward under speed control and brakes to a stop by default', async () => {
  const keys: string[] = [];
  const bike = {
    x: 0,
    z: 0,
    yaw: Math.PI / 2,
    speedMps: 0,
    canRide: true,
    arrived: false,
  };
  const input = createRideInput((code, pressed) => {
    keys.push(`${code}:${pressed}`);
    if (pressed && code === 'W') Object.assign(bike, { x: 9, speedMps: 6 });
    if (pressed && code === 'S') Object.assign(bike, { x: 12, speedMps: 0 });
  });

  const move = await input.move({ meters: 12 }, () => bike);

  assert.deepEqual(move, {
    requestedMeters: 12,
    movedMeters: 12,
    ended: 'target',
  });
  assert.deepEqual(keys, ['W:true', 'W:false', 'S:true', 'S:false']);
});

test('cruises between commands but brakes instead if the route arrives', async () => {
  const keys: string[] = [];
  const bike = {
    x: 0,
    z: 0,
    yaw: Math.PI / 2,
    speedMps: 6,
    canRide: true,
    arrived: false,
  };
  const input = createRideInput((code, pressed) => {
    keys.push(`${code}:${pressed}`);
    if (pressed && code === 'S') bike.speedMps = 0;
  });

  const moving = input.move({ meters: 12, finish: 'cruise' }, () => bike);
  bike.x = 12;
  assert.equal((await moving).ended, 'target');
  assert.equal(bike.speedMps, 6);
  assert.deepEqual(keys, ['W:true', 'W:false']);

  const arriving = input.move({ meters: 12, finish: 'cruise' }, () => bike);
  bike.arrived = true;
  assert.equal((await arriving).ended, 'arrived');
  assert.equal(bike.speedMps, 0);
  assert.deepEqual(keys.slice(2), ['W:true', 'W:false', 'S:true', 'S:false']);
});

test('releases the pedal key immediately when a measured move is cancelled', async () => {
  const keys: string[] = [];
  const input = createRideInput((code, pressed) =>
    keys.push(`${code}:${pressed}`),
  );
  const motion = input.move({ meters: 80 }, () => ({
    x: 0,
    z: 0,
    yaw: 0,
    speedMps: 0,
    canRide: true,
    arrived: false,
  }));

  input.stop();

  await assert.rejects(motion, /interrupted/);
  assert.deepEqual(keys, ['W:true', 'W:false']);
});

test('rejects unknown keys, opposing controls and out-of-range durations', async () => {
  const keys: string[] = [];
  const input = createRideInput((code) => keys.push(code));

  for (const step of [
    { keys: ['Escape'], durationMs: 500 },
    { keys: ['A', 'D'], durationMs: 500 },
    { keys: ['W'], durationMs: 9000 },
  ])
    await assert.rejects(input.step(step), /Invalid ride step/);

  assert.deepEqual(keys, []);
  await input.step({ keys: ['S'], durationMs: 50 });
  assert.deepEqual(keys, ['S', 'S']);
});
