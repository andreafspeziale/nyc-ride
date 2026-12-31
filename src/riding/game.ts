import type { GroundPosition, RiderPosition } from '../common/geometry';
import { isFiniteNumber, isList, isRecord } from '../common/validation';
import type { RideSample, SampleRoad } from '../exploration/tracker';
import {
  nearestRoad,
  type RoadEdge,
  type RoadHit,
  type StreetGraph,
} from '../navigation/roads';
import { isNycRideable, type RouteSegment } from '../navigation/routing';

interface GameRuntime {
  ready?: boolean | undefined;
  ctx: {
    world: { graph: StreetGraph };
    rider: { state: string; at: GroundPosition; yaw: number; speed?: unknown };
    clock: { paused: unknown };
    bus: { on(event: string, callback: () => void): void };
    ui: HTMLElement;
  };
}

function isGameRuntime(value: unknown): value is GameRuntime {
  if (!isRecord(value) || !isRecord(value.ctx)) return false;
  const { world, rider, clock, bus, ui } = value.ctx;
  if (
    !isRecord(world) ||
    !isRecord(world.graph) ||
    !isRecord(rider) ||
    !isRecord(rider.at)
  )
    return false;
  const { graph } = world;
  // The game's graph and HUD are private APIs; verify their runtime shape here.
  return (
    (value.ready === undefined || typeof value.ready === 'boolean') &&
    typeof rider.state === 'string' &&
    isList(graph.edges) &&
    isList(graph.nodes) &&
    [graph.nearest, graph.within, graph.at].every(
      (method) => typeof method === 'function',
    ) &&
    [rider.at.x, rider.at.y, rider.at.z, rider.yaw].every(isFiniteNumber) &&
    isRecord(clock) &&
    isRecord(bus) &&
    typeof bus.on === 'function' &&
    isRecord(ui) &&
    typeof ui.querySelector === 'function'
  );
}

function mapIdFrom(files: unknown): string | null {
  if (!isRecord(files)) return null;
  const city = Object.keys(files).find((path) =>
    /^world\/city(?:-[a-f\d]+)?\.bin$/.test(path),
  );
  const entry = city ? files[city] : undefined;
  return isList(entry) && typeof entry[1] === 'string' ? entry[1] : null;
}

export function findNycGame(page: object) {
  const game: unknown = '__fw' in page ? page.__fw : undefined;
  if (!isGameRuntime(game)) return null;
  const { graph } = game.ctx.world;
  const { rider, clock, bus, ui } = game.ctx;

  // The loading screen has a decoy minimap outside the live game UI.
  const source = ui.querySelector<HTMLCanvasElement>('.dial .disc > canvas');
  const line = source?.closest('.here')?.querySelector('.line');
  if (!source || !line) return null;
  const nativeContext = minimapContext(source);
  if (!nativeContext) return null;

  return {
    graph,
    line,
    // Edge indices belong to one version of the game map.
    mapId: mapIdFrom('__fwFiles' in page ? page.__fwFiles : undefined),
    currentRider(): RiderPosition {
      const { x, y, z } = rider.at;
      return { x, y, z, yaw: rider.yaw };
    },
    currentStreet() {
      const road = snapNycExplorationRoad(graph, rider.at);
      return road ? (graph.edges[road.edge]?.name ?? null) : null;
    },
    drivingState() {
      return {
        state: rider.state,
        canRide: Boolean(
          game.ready && !clock.paused && rider.state === 'riding',
        ),
        speedMps: isFiniteNumber(rider.speed) ? rider.speed : null,
      };
    },
    sample(time: number, hidden: boolean): RideSample | null {
      if (hidden || !game.ready || clock.paused || rider.state !== 'riding')
        return null;
      const { x, z } = rider.at;
      return { x, z, time, road: snapNycExplorationRoad(graph, rider.at) };
    },
    onRideInterrupt(interrupt: () => void) {
      bus.on('map.fly', interrupt);
      bus.on('map.pick', interrupt);
    },
    routeLayer(navigation: RouteView) {
      return createNycMapLayer(source, nativeContext, graph, navigation);
    },
  };
}

function minimapContext(source: HTMLCanvasElement) {
  try {
    const context = source.getContext('2d');
    return typeof context?.getTransform === 'function' ? context : null;
  } catch {
    return null;
  }
}

function snapNycExplorationRoad(
  graph: StreetGraph,
  position: GroundPosition,
): SampleRoad | null {
  // shortcut: nearest-road matching can confuse parallel streets; use recent heading if this shows up in rides.
  const road = nearestRoad(graph, position, 24, isNycRideable);
  if (!road) return null;

  const edge = graph.edges[road.edge];
  if (
    !edge ||
    road.distance > edge.width / 2 + 3 ||
    Math.abs(road.y - position.y) > 4
  )
    return null;
  return {
    edge: road.edge,
    s: road.s,
    from: edge.from,
    to: edge.to,
    length: edge.length,
  };
}

function traceNycSpan(
  ctx: CanvasRenderingContext2D,
  graph: StreetGraph,
  edge: RoadEdge,
  start: number,
  end: number,
) {
  const point: Partial<RoadHit> = {};
  graph.at(edge.index, start, 0, point);
  if (point.x === undefined || point.z === undefined) return;
  ctx.moveTo(point.x, point.z);

  const points = edge.points;
  let along = 0;
  for (let i = 3; i < points.length; i += 3) {
    const x = points[i];
    const z = points[i + 2];
    const lastX = points[i - 3];
    const lastZ = points[i - 1];
    if (
      x === undefined ||
      z === undefined ||
      lastX === undefined ||
      lastZ === undefined
    )
      break;
    along += Math.hypot(x - lastX, z - lastZ);
    if (along >= end) break;
    if (along > start) ctx.lineTo(x, z);
  }

  graph.at(edge.index, end, 0, point);
  if (point.x !== undefined && point.z !== undefined)
    ctx.lineTo(point.x, point.z);
}

interface RouteView {
  readonly segments: readonly RouteSegment[];
  readonly revision: number;
}

function createNycMapLayer(
  source: HTMLCanvasElement,
  nativeContext: CanvasRenderingContext2D,
  graph: StreetGraph,
  navigation: RouteView,
) {
  const overlay = document.createElement('canvas');
  overlay.className = 'nyc-ride-route';
  overlay.setAttribute('aria-hidden', 'true');

  const ctx = overlay.getContext('2d');
  const observer = new MutationObserver(paint);
  const nearby: number[] = [];
  let lastPaint: string | undefined;
  let lastStyle: string | undefined;

  function paint() {
    if (!ctx || !source.style.transform) return;
    if (source.style.cssText !== lastStyle) {
      lastStyle = source.style.cssText;
      overlay.style.cssText = lastStyle;
    }
    if (overlay.width !== source.width) overlay.width = source.width;
    if (overlay.height !== source.height) overlay.height = source.height;

    const { a: scale, e: offsetX, f: offsetZ } = nativeContext.getTransform();
    const paintKey = `${source.width}:${source.height}:${scale}:${offsetX}:${offsetZ}:${navigation.revision}`;
    if (paintKey === lastPaint || scale <= 0) return;
    lastPaint = paintKey;

    ctx.resetTransform();
    ctx.clearRect(0, 0, overlay.width, overlay.height);
    const segments = navigation.segments;
    if (!segments.length) return;

    ctx.setTransform(scale, 0, 0, scale, offsetX, offsetZ);
    ctx.strokeStyle = '#ffd36b';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = 8;
    ctx.beginPath();

    const x = (overlay.width / 2 - offsetX) / scale;
    const z = (overlay.height / 2 - offsetZ) / scale;
    const radius = Math.hypot(overlay.width, overlay.height) / (2 * scale);
    const count = graph.within(x, z, radius, nearby);
    const visible = new Set(nearby.slice(0, count));
    for (const { edge, start, end } of segments) {
      const road = graph.edges[edge];
      if (road && visible.has(edge))
        traceNycSpan(
          ctx,
          graph,
          road,
          Math.min(start, end),
          Math.max(start, end),
        );
    }
    ctx.stroke();
  }

  return {
    paint,
    mount() {
      source.after(overlay);
      observer.observe(source, {
        attributes: true,
        attributeFilter: ['style', 'width', 'height'],
      });
    },
    unmount() {
      observer.disconnect();
      overlay.remove();
    },
  };
}
