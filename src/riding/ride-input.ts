import { angleBetween, toDegrees } from '../common/geometry';
import {
  isFiniteNumber,
  isInteger,
  isList,
  isRecord,
} from '../common/validation';

export const rideKeys = ['W', 'A', 'S', 'D'] as const;
type RideKey = (typeof rideKeys)[number];
export const minStepMs = 50;
export const maxStepMs = 3000;
export const maxTurnDegrees = 180;
export const minTurnSpeedMps = 1;
export const maxTurnSpeedMps = 4;
export const moveFinishes = ['stop', 'roll', 'cruise'] as const;
export const maxMoveMeters = 80;
export const maxMoveMs = 20_000;

interface MotionState extends SteeringState {
  x: number;
  z: number;
  arrived: boolean;
}

type MoveEnd = 'target' | 'arrived' | 'blocked' | 'unavailable' | 'timeout';

interface SteeringState {
  yaw: number;
  speedMps: number | null;
  canRide: boolean;
}

type SteeringLimit = 'too-slow' | 'too-fast' | 'unavailable';

function steeringLimit({
  yaw,
  speedMps,
  canRide,
}: SteeringState): SteeringLimit | undefined {
  if (!canRide || !isFiniteNumber(yaw) || !isFiniteNumber(speedMps))
    return 'unavailable';
  if (speedMps < minTurnSpeedMps) return 'too-slow';
  if (speedMps > maxTurnSpeedMps) return 'too-fast';
}

function isRideKey(value: unknown): value is RideKey {
  return rideKeys.some((key) => key === value);
}

function readStep(value: unknown) {
  if (
    !isRecord(value) ||
    !isList(value.keys) ||
    !value.keys.every(isRideKey) ||
    !isInteger(value.durationMs)
  )
    return null;
  const keys = new Set(value.keys);
  if (
    keys.size === 0 ||
    keys.size !== value.keys.length ||
    (keys.has('W') && keys.has('S')) ||
    (keys.has('A') && keys.has('D'))
  )
    return null;
  if (value.durationMs < minStepMs || value.durationMs > maxStepMs) return null;
  return { keys: [...keys], durationMs: value.durationMs };
}

export function createRideInput(
  send: (key: RideKey, pressed: boolean) => void,
) {
  let interrupt: (() => void) | undefined;

  function run<End extends string>(
    durationMs: number,
    decide: () => readonly RideKey[] | End,
    signal?: AbortSignal,
    track = true,
  ) {
    if (interrupt) throw new Error('A ride step is already in progress.');
    if (signal?.aborted) throw new Error('Ride step interrupted.');

    return new Promise<End | 'timeout'>((resolve, reject) => {
      const held = new Set<RideKey>();
      function apply(keys: readonly RideKey[]) {
        for (const key of held) {
          if (keys.includes(key)) continue;
          held.delete(key);
          send(key, false);
        }
        for (const key of keys) {
          if (interrupt !== stop) return;
          if (held.has(key)) continue;
          held.add(key);
          send(key, true);
        }
      }
      function release() {
        clearTimeout(timer);
        clearInterval(watch);
        signal?.removeEventListener('abort', stop);
        interrupt = undefined;
        apply([]);
      }
      function finish(reason: End | 'timeout') {
        release();
        resolve(reason);
      }
      function poll() {
        try {
          const decision = decide();
          if (typeof decision === 'string') finish(decision);
          else apply(decision);
        } catch (error) {
          release();
          reject(error);
        }
      }
      function stop() {
        release();
        reject(new Error('Ride step interrupted.'));
      }

      const timer = setTimeout(() => finish('timeout'), durationMs);
      const watch = track ? setInterval(poll, 16) : undefined;
      interrupt = stop;
      signal?.addEventListener('abort', stop, { once: true });
      poll();
    });
  }

  async function step(
    value: unknown,
    signal?: AbortSignal,
    canContinue?: () => boolean,
  ) {
    const action = readStep(value);
    if (!action)
      throw new Error(
        'Invalid ride step. Use W/A/S/D, no opposing or duplicate keys, and 50–3000 ms.',
      );
    await run(
      action.durationMs,
      () => (canContinue?.() === false ? 'stopped' : action.keys),
      signal,
      Boolean(canContinue),
    );
  }

  async function turn(
    input: unknown,
    read: () => SteeringState & { arrived?: boolean },
    signal?: AbortSignal,
  ) {
    if (
      !isRecord(input) ||
      !isInteger(input.degrees) ||
      !input.degrees ||
      Math.abs(input.degrees) > maxTurnDegrees
    )
      throw new Error(
        `Enter a non-zero integer turn between -${maxTurnDegrees} and ${maxTurnDegrees} degrees.`,
      );

    const requestedDegrees = input.degrees;
    const initial = read();
    const limit = steeringLimit(initial);
    if (limit === 'unavailable')
      throw new Error('Bike heading or speed is unavailable.');
    if (limit === 'too-slow')
      throw new Error(
        `Roll forward at ${minTurnSpeedMps} m/s or more before turning.`,
      );
    if (limit === 'too-fast')
      throw new Error(
        `Slow down to ${maxTurnSpeedMps} m/s or less before turning.`,
      );

    const direction = Math.sign(requestedDegrees);
    let yaw = initial.yaw;
    let turned = 0;
    const keys: readonly RideKey[] = [direction > 0 ? 'D' : 'A'];
    const ended = await run(
      maxStepMs,
      () => {
        const next = read();
        if (next.canRide && isFiniteNumber(next.yaw)) {
          turned += toDegrees(angleBetween(yaw, next.yaw));
          yaw = next.yaw;
        }

        if (next.arrived) return 'arrived';
        const reason = steeringLimit(next);
        if (reason) return reason;
        if (direction * turned >= Math.abs(requestedDegrees)) return 'target';
        return keys;
      },
      signal,
    );
    return { requestedDegrees, turnedDegrees: Math.round(turned), ended };
  }

  async function move(
    input: unknown,
    read: () => MotionState,
    signal?: AbortSignal,
  ) {
    if (
      !isRecord(input) ||
      !isInteger(input.meters) ||
      input.meters < 0 ||
      input.meters > maxMoveMeters ||
      (input.finish !== undefined &&
        !moveFinishes.some((finish) => finish === input.finish))
    )
      throw new Error(
        `Enter 0–${maxMoveMeters} meters and optionally finish with stop, roll, or cruise.`,
      );

    const requestedMeters = input.meters;
    const cruiseSpeed = 7;
    const finishSpeed =
      requestedMeters === 0
        ? 0
        : input.finish === 'cruise'
          ? cruiseSpeed
          : input.finish === 'roll'
            ? 2.4
            : 0;
    const { x: startX, z: startZ, yaw } = read();
    const east = Math.sin(yaw);
    const south = -Math.cos(yaw);
    const start = performance.now();
    let lastProgress = start;
    let best = 0;
    let moved = 0;
    let stopping: MoveEnd | undefined;
    const ended = await run<MoveEnd>(
      maxMoveMs,
      () => {
        const { x, z, speedMps, canRide, arrived } = read();
        if (
          !canRide ||
          !isFiniteNumber(speedMps) ||
          !isFiniteNumber(x) ||
          !isFiniteNumber(z) ||
          !isFiniteNumber(yaw)
        )
          return 'unavailable';

        moved = (x - startX) * east + (z - startZ) * south;
        const remaining = requestedMeters - moved;
        const now = performance.now();
        if (moved >= best + 0.35) {
          best = moved;
          lastProgress = now;
        }

        if (arrived) stopping = 'arrived';
        if (!stopping) {
          if (requestedMeters === 0 || remaining <= 0.6) stopping = 'target';
          else if (now - lastProgress >= 2000) stopping = 'blocked';
          else if (now - start >= maxMoveMs - 4000) stopping = 'timeout';
        }
        if (stopping) {
          const releaseSpeed =
            stopping === 'target' && finishSpeed ? finishSpeed + 0.4 : 0.2;
          return speedMps <= releaseSpeed ? stopping : ['S'];
        }

        // Slow down for the last meters so releasing the key does not overshoot.
        const target = Math.min(
          cruiseSpeed,
          Math.sqrt(finishSpeed ** 2 + 4 * remaining),
        );
        if (speedMps > target + 0.4) return ['S'];
        if (speedMps < target - 0.4) return ['W'];
        return [];
      },
      signal,
    );

    return { requestedMeters, movedMeters: Math.round(moved * 10) / 10, ended };
  }

  function readiness(state: SteeringState & { arrived: boolean }) {
    const movementInProgress = interrupt !== undefined;
    const turnReadiness = movementInProgress
      ? 'busy'
      : state.arrived
        ? 'arrived'
        : (steeringLimit(state) ?? 'ready');
    return { movementInProgress, turnReadiness };
  }

  return { step, turn, move, readiness, stop: () => interrupt?.() };
}
