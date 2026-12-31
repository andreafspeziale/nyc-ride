import { isInteger, isList, isRecord } from '../common/validation';
import { moveFinishes, rideKeys } from './ride-input';

function traceCommand(tool: string, input: unknown) {
  if (!isRecord(input)) return;
  const { keys, durationMs, degrees, meters, finish } = input;
  if (tool === 'ride_step')
    return {
      keys: isList(keys)
        ? rideKeys.filter((key) => keys.includes(key))
        : undefined,
      durationMs: isInteger(durationMs) ? durationMs : undefined,
    };
  if (tool === 'ride_turn' && isInteger(degrees)) return { degrees };
  if (tool === 'ride_move' && isInteger(meters))
    return {
      meters,
      finish: moveFinishes.find((value) => value === finish) ?? 'stop',
    };
}

export function createRideTrace(snapshot: () => object) {
  let lastEnd: number | undefined;

  return async function trace(
    tool: string,
    input: unknown,
    execute: () => unknown,
  ) {
    const before = snapshot();
    const start = performance.now();
    const gapMs = lastEnd === undefined ? null : Math.round(start - lastEnd);
    let result: unknown;
    try {
      result = await execute();
      return result;
    } finally {
      lastEnd = performance.now();
      console.debug(
        'NYC Ride trace',
        JSON.stringify({
          tool: tool,
          command: traceCommand(tool, input),
          startMs: Math.round(start),
          gapMs,
          durationMs: Math.round(lastEnd - start),
          outcome:
            result === undefined
              ? 'error'
              : isRecord(result) && result.ok === false
                ? 'failed'
                : 'ok',
          before,
          after: snapshot(),
          turn: isRecord(result) ? result.turn : undefined,
          move: isRecord(result) ? result.move : undefined,
        }),
      );
    }
  };
}
