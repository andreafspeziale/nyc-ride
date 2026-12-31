import { toDegrees } from '../common/geometry';
import { isRecord } from '../common/validation';
import type { createNycNavigation } from '../navigation/navigation';
import type { findNycGame } from './game';
import {
  createRideInput,
  maxMoveMeters,
  maxMoveMs,
  maxStepMs,
  maxTurnDegrees,
  maxTurnSpeedMps,
  minStepMs,
  minTurnSpeedMps,
  moveFinishes,
  rideKeys,
} from './ride-input';
import { createRideTrace } from './ride-trace';

type Bike = Pick<
  NonNullable<ReturnType<typeof findNycGame>>,
  'currentRider' | 'currentStreet' | 'drivingState' | 'onRideInterrupt'
>;
type Navigation = Pick<
  ReturnType<typeof createNycNavigation>,
  | 'arrived'
  | 'headingErrorDegrees'
  | 'ownsInput'
  | 'setDestination'
  | 'status'
  | 'update'
>;

interface ToolExecution {
  signal?: AbortSignal;
}

interface Tool {
  name: string;
  description: string;
  inputSchema: object;
  annotations?: { readOnlyHint?: boolean; untrustedContentHint?: boolean };
  execute(input: unknown, context?: ToolExecution): unknown;
}

interface ModelContext {
  registerTool(
    tool: Tool,
    options: { signal: AbortSignal },
  ): void | Promise<void>;
}

function hasModelContext(value: unknown): value is ModelContext {
  return isRecord(value) && typeof value.registerTool === 'function';
}

function modelContext(): ModelContext | undefined {
  if ('modelContext' in document && hasModelContext(document.modelContext))
    return document.modelContext;
  if (
    'modelContext' in window.navigator &&
    hasModelContext(window.navigator.modelContext)
  )
    return window.navigator.modelContext;
}

export function createAgentRiding(
  game: Bike,
  navigation: Navigation,
  isDebugLoggingEnabled: () => boolean,
) {
  const model = modelContext();
  if (!model) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'nyc-ride-agent';
  button.title = 'Enable agent riding';
  button.setAttribute('aria-label', 'Agent riding');
  button.setAttribute('aria-pressed', 'false');

  const svgNamespace = 'http://www.w3.org/2000/svg';
  const icon = document.createElementNS(svgNamespace, 'svg');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('aria-hidden', 'true');
  const robot = document.createElementNS(svgNamespace, 'path');
  robot.setAttribute(
    'd',
    'M12 6V3m-1 0h2M7 6h10a3 3 0 0 1 3 3v8a3 3 0 0 1-3 3H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3ZM4 13H2m20 0h-2M9 12v2m6-2v2',
  );
  icon.append(robot);
  button.append(icon);

  let session: AbortController | undefined;
  const control = createRideInput((key, pressed) => {
    window.dispatchEvent(
      new KeyboardEvent(pressed ? 'keydown' : 'keyup', {
        key: key.toLowerCase(),
        code: `Key${key}`,
        cancelable: true,
      }),
    );
  });

  function drivingState() {
    const state = game.drivingState();
    return { ...state, canRide: state.canRide && !document.hidden };
  }

  function status(refresh = false) {
    const driving = drivingState();
    if (refresh && driving.canRide) navigation.update(performance.now(), true);

    const { x, z, yaw } = game.currentRider();
    const route = navigation.status();
    return {
      ...route,
      ...driving,
      ...control.readiness({ ...driving, yaw, arrived: route.arrived }),
      street: game.currentStreet(),
      position: { x, z },
      yawDegrees: Math.round(toDegrees(yaw)),
      headingErrorDegrees: navigation.headingErrorDegrees(yaw),
    };
  }

  function readMotion() {
    const { canRide, speedMps } = drivingState();
    return {
      ...game.currentRider(),
      speedMps,
      canRide,
      arrived: navigation.arrived,
    };
  }

  function traceState() {
    const {
      guidance,
      street,
      position,
      speedMps,
      yawDegrees,
      headingErrorDegrees,
      movementInProgress,
      turnReadiness,
    } = status();
    return {
      street,
      position,
      speedMps,
      yawDegrees,
      headingErrorDegrees,
      movementInProgress,
      turnReadiness,
      routeState: guidance?.kind ?? null,
      remainingMeters:
        guidance?.kind === 'route' ? Math.round(guidance.meters) : undefined,
      maneuver: guidance?.kind === 'route' ? guidance.maneuver : undefined,
    };
  }

  function turnOff() {
    control.stop();
    session?.abort();
    session = undefined;
    button.title = 'Enable agent riding';
    button.setAttribute('aria-pressed', 'false');
  }

  async function turnOn(context: ModelContext) {
    const controller = new AbortController();
    session = controller;
    button.title = 'Stop agent riding';
    button.setAttribute('aria-pressed', 'true');
    let trace: ReturnType<typeof createRideTrace> | undefined;

    function actionSignal(execution?: ToolExecution) {
      return execution?.signal
        ? AbortSignal.any([controller.signal, execution.signal])
        : controller.signal;
    }

    function beginMotion(execution?: ToolExecution) {
      if (!drivingState().canRide)
        throw new Error(
          'The game tab must be visible and the bike ready to ride.',
        );

      navigation.update(performance.now(), true);
      return actionSignal(execution);
    }

    async function finishMotion(signal: AbortSignal, brakedOnArrival = false) {
      const after = status(true);
      if (!after.arrived || brakedOnArrival) return after;

      await control.move({ meters: 0 }, readMotion, signal);
      return status(true);
    }

    async function motion(
      execution: ToolExecution | undefined,
      action: (signal: AbortSignal) => Promise<object | void>,
    ) {
      const signal = beginMotion(execution);
      const result = navigation.arrived ? undefined : await action(signal);
      return { ...(await finishMotion(signal)), ...result };
    }

    const tools: Tool[] = [
      {
        name: 'set_destination',
        description:
          'Set a full Manhattan street address using the same offline navigation as the HUD. Does not move the bike.',
        inputSchema: {
          type: 'object',
          properties: {
            address: { type: 'string', minLength: 1, maxLength: 120 },
          },
          required: ['address'],
          additionalProperties: false,
        },
        annotations: { untrustedContentHint: true },
        async execute(input, execution) {
          if (
            !isRecord(input) ||
            typeof input.address !== 'string' ||
            !input.address.trim() ||
            input.address.length > 120
          )
            throw new Error('Enter a full Manhattan street address.');
          const result = await navigation.setDestination(
            input.address.trim(),
            actionSignal(execution),
          );
          return { ...result, ...status() };
        },
      },
      {
        name: 'ride_status',
        description:
          'Read the bike speed in m/s, position, yaw in degrees, and current navigation. Positive heading error means right. ' +
          'For a left/right maneuver, degrees is the angle between roads. exitHeadingErrorDegrees is the correction from the bike’s yaw to the outgoing road: zero means aligned; null means unavailable. Check maneuver.meters and use the correction only when the turn is imminent. ' +
          'If movementInProgress is true, wait for the active call to finish. turnReadiness says ready, busy, too-slow, too-fast, unavailable, or arrived. ' +
          'After a movement error, read status once and do not retry the same request in the same state.',
        inputSchema: {
          type: 'object',
          properties: {},
          additionalProperties: false,
        },
        annotations: { untrustedContentHint: true },
        execute: () => status(true),
      },
      {
        name: 'ride_step',
        description:
          'Hold raw bike keys for a bounded time, then release them and report status. W pedals, A/D steer, and S is the game’s brake key. Releasing W does not brake. To brake to a stop, use ride_move with meters=0 instead of holding S. No automatic steering or route following.',
        inputSchema: {
          type: 'object',
          properties: {
            keys: {
              type: 'array',
              items: { type: 'string', enum: rideKeys },
              minItems: 1,
              maxItems: 2,
              uniqueItems: true,
            },
            durationMs: {
              type: 'integer',
              minimum: minStepMs,
              maximum: maxStepMs,
            },
          },
          required: ['keys', 'durationMs'],
          additionalProperties: false,
        },
        annotations: { untrustedContentHint: true },
        execute: (input, execution) =>
          motion(execution, (signal) =>
            control.step(input, signal, () => {
              const { canRide, arrived } = readMotion();
              return canRide && !arrived;
            }),
          ),
      },
      {
        name: 'ride_turn',
        description:
          `Steer relative to the bike: degrees must be a non-zero integer (positive right, negative left). Use only when turnReadiness is ready: the bike must be rolling forward at ${minTurnSpeedMps}–${maxTurnSpeedMps} m/s. ` +
          'Ready means you can steer, not that you are at the junction. Check maneuver.meters. ' +
          `Holds only the steering key until the measured angle is reached or ${maxStepMs / 1000} seconds pass, then reports the actual turn. ` +
          'Does not pedal, brake, or follow the route. Approach with ride_move and finish=roll. When the turn is imminent, use the latest exitHeadingErrorDegrees, not the road-to-road angle.',
        inputSchema: {
          type: 'object',
          properties: {
            degrees: {
              type: 'integer',
              minimum: -maxTurnDegrees,
              maximum: maxTurnDegrees,
              not: { const: 0 },
            },
          },
          required: ['degrees'],
          additionalProperties: false,
        },
        annotations: { untrustedContentHint: true },
        execute: (input, execution) =>
          motion(execution, async (signal) => ({
            turn: await control.turn(input, readMotion, signal),
          })),
      },
      {
        name: 'ride_move',
        description:
          `Move forward without steering for 0–${maxMoveMeters} meters, for up to ${maxMoveMs / 1000} seconds. Set a client timeout longer than this (e.g. 25 seconds). ` +
          'The distance is yours to choose: stay short of the next turn, as this does not follow the route. Brakes by default. Use finish=cruise for a clear straight you will continue immediately, finish=roll to approach a turn slowly, or meters=0 to brake now. It reports distance and why it ended.',
        inputSchema: {
          type: 'object',
          properties: {
            meters: { type: 'integer', minimum: 0, maximum: maxMoveMeters },
            finish: { type: 'string', enum: moveFinishes },
          },
          required: ['meters'],
          additionalProperties: false,
        },
        annotations: { untrustedContentHint: true },
        async execute(input, execution) {
          const signal = beginMotion(execution);
          const move = await control.move(input, readMotion, signal);
          return {
            ...(await finishMotion(signal, move.ended === 'arrived')),
            move,
          };
        },
      },
    ];

    try {
      await Promise.all(
        tools.map((tool) =>
          context.registerTool(
            {
              ...tool,
              execute(input, execution) {
                if (controller.signal.aborted)
                  throw new Error('Agent riding is disabled.');
                if (!isDebugLoggingEnabled()) {
                  trace = undefined;
                  return tool.execute(input, execution);
                }
                trace ??= createRideTrace(traceState);
                return trace(tool.name, input, () =>
                  tool.execute(input, execution),
                );
              },
            },
            { signal: controller.signal },
          ),
        ),
      );
    } catch (error) {
      if (session === controller) {
        turnOff();
        button.title = 'Agent riding unavailable. Click to retry.';
        console.warn('NYC Ride could not register WebMCP tools:', error);
      }
    }
  }

  button.addEventListener('click', (event) => {
    if (!event.isTrusted) return;
    button.blur();
    if (session) turnOff();
    else void turnOn(model);
  });
  window.addEventListener(
    'keydown',
    (event) => {
      if (!session || !event.isTrusted) return;
      const inNavigation = navigation.ownsInput(event.target);
      if (
        event.code === 'Escape' ||
        (!inNavigation &&
          /^(Key[WASD]|Arrow(Up|Left|Down|Right)|Space|KeyX)$/.test(event.code))
      ) {
        turnOff();
      }
    },
    true,
  );
  window.addEventListener('blur', control.stop);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) control.stop();
  });
  game.onRideInterrupt(control.stop);

  return { button, turnOff };
}
