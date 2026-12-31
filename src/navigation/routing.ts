import { angleBetween, toDegrees } from '../common/geometry';
import { isInteger, isList, isRecord } from '../common/validation';
import type { RoadEdge, RoadHit, RoadLocation, StreetGraph } from './roads';

export interface RouteSegment {
  edge: number;
  start: number;
  end: number;
}
export interface Route {
  meters: number;
  segments: RouteSegment[];
}
export type Maneuver =
  | { type: 'arrive' | 'turn-around' | 'straight'; meters: number }
  | {
      type: 'right' | 'left';
      meters: number;
      degrees: number;
      exitHeadingErrorDegrees: number | null;
      street: string | undefined;
    };

export function isNycRideable(edge: RoadEdge): boolean {
  return edge.bikes && !edge.tunnel && edge.length > 0;
}

const bikeStripKind = 2;

function canTraverse(edge: RoadEdge, start: number, end: number): boolean {
  if (!isNycRideable(edge)) return false;
  if (start === end) return true;

  const { lanesForward, lanesBack, strips } = edge;
  const direction = end > start ? 1 : -1;
  const lanes = direction === 1 ? lanesForward : lanesBack;
  const oppositeLanes = direction === 1 ? lanesBack : lanesForward;
  if (isInteger(lanes) && lanes > 0) return true;

  let knownDirection =
    lanes === 0 && isInteger(oppositeLanes) && oppositeLanes > 0;
  if (isList(strips)) {
    for (const strip of strips) {
      if (!isRecord(strip) || strip.kind !== bikeStripKind) continue;
      if (strip.dir === 0 || strip.dir === direction) return true;
      if (strip.dir === -direction) knownDirection = true;
    }
  }
  return !knownDirection;
}

export function findNycRoute(
  graph: StreetGraph,
  origin: RoadLocation,
  target: RoadLocation,
): Route | null {
  const { edges, nodes } = graph;
  const first = edges[origin.edge];
  const last = edges[target.edge];
  if (!first || !last) return null;
  const direct =
    origin.edge === target.edge && canTraverse(first, origin.s, target.s);
  let best = direct ? Math.abs(origin.s - target.s) : Infinity;
  let arrival: { node: number; start: number } | undefined;

  const distance = new Float64Array(nodes.length).fill(Infinity);
  const incoming: (RouteSegment & { previous: number | null })[] = [];
  const frontier = new Set<number>();

  function reach(
    node: number,
    cost: number,
    previous: number | null,
    edge: number,
    start: number,
    end: number,
  ) {
    const known = distance[node];
    if (known === undefined || cost >= known || cost >= best) return;
    const road = edges[edge];
    if (!road || !canTraverse(road, start, end)) return;

    distance[node] = cost;
    incoming[node] = { previous, edge, start, end };
    frontier.add(node);
  }

  reach(first.from, origin.s, null, origin.edge, origin.s, 0);
  reach(
    first.to,
    first.length - origin.s,
    null,
    origin.edge,
    origin.s,
    first.length,
  );

  while (frontier.size) {
    let node: number | undefined;
    let cost = Infinity;
    for (const candidate of frontier) {
      const known = distance[candidate] ?? Infinity;
      if (known < cost) {
        node = candidate;
        cost = known;
      }
    }
    if (node === undefined || cost >= best) break;
    frontier.delete(node);

    for (const [endpoint, start] of [
      [last.from, 0],
      [last.to, last.length],
    ] as const) {
      const total = cost + Math.abs(start - target.s);
      if (
        node === endpoint &&
        total < best &&
        canTraverse(last, start, target.s)
      ) {
        best = total;
        arrival = { node, start };
      }
    }

    for (const id of nodes[node]?.edges ?? []) {
      const edge = edges[id];
      if (!edge) continue;
      const forward = node === edge.from;
      reach(
        forward ? edge.to : edge.from,
        cost + edge.length,
        node,
        id,
        forward ? 0 : edge.length,
        forward ? edge.length : 0,
      );
    }
  }

  if (!Number.isFinite(best)) return null;

  const segments: RouteSegment[] = [];
  function add(edge: number, start: number, end: number) {
    if (Math.abs(start - end) > 0.001) segments.push({ edge, start, end });
  }

  if (arrival) {
    add(target.edge, arrival.start, target.s);
    for (let node: number | null = arrival.node; node !== null;) {
      const link: (RouteSegment & { previous: number | null }) | undefined =
        incoming[node];
      if (!link) return null;
      add(link.edge, link.start, link.end);
      node = link.previous;
    }
    segments.reverse();
  } else {
    add(origin.edge, origin.s, target.s);
  }
  return { meters: best, segments };
}

export function segmentYaw(
  graph: StreetGraph,
  segment: RouteSegment,
  from: 'start' | 'end',
  lookAhead = 1,
): number | undefined {
  const point: Partial<RoadHit> = {};
  const direction = Math.sign(segment.end - segment.start);
  const offset =
    Math.min(lookAhead, Math.abs(segment.end - segment.start) / 2) * direction;
  graph.at(
    segment.edge,
    from === 'end' ? segment.end - offset : segment.start + offset,
    0,
    point,
  );
  return point.yaw === undefined
    ? undefined
    : point.yaw + (direction < 0 ? Math.PI : 0);
}

export const arrivalMeters = 12;

export function nextNycManeuver(
  graph: StreetGraph,
  route: Route,
  riderYaw: number,
): Maneuver {
  if (route.meters <= arrivalMeters)
    return { type: 'arrive', meters: route.meters };

  const [first, ...remaining] = route.segments;
  if (!first) return { type: 'straight', meters: route.meters };
  if (
    Math.abs(angleBetween(riderYaw, segmentYaw(graph, first, 'start') ?? NaN)) >
    2.1
  ) {
    return { type: 'turn-around', meters: 0 };
  }

  let meters = 0;
  let previous = first;
  for (const next of remaining) {
    meters += Math.abs(previous.end - previous.start);
    const entryYaw = segmentYaw(graph, previous, 'end');
    const exitYaw = segmentYaw(graph, next, 'start');
    previous = next;
    if (entryYaw === undefined || exitYaw === undefined) continue;

    const turn = angleBetween(entryYaw, exitYaw);
    if (Math.abs(turn) > 0.65) {
      return {
        type: turn > 0 ? 'right' : 'left',
        meters,
        degrees: Math.round(toDegrees(turn)),
        exitHeadingErrorDegrees: Number.isFinite(riderYaw)
          ? Math.round(toDegrees(angleBetween(riderYaw, exitYaw)))
          : null,
        street: graph.edges[next.edge]?.name,
      };
    }
  }
  return { type: 'straight', meters: route.meters };
}
