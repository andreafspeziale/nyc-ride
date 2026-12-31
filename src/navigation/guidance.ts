import type { RiderPosition } from '../common/geometry';
import type { Address } from './address';
import {
  nearestRoad,
  type RoadEdge,
  type RoadHit,
  type RoadLocation,
  type StreetGraph,
} from './roads';
import {
  arrivalMeters,
  findNycRoute,
  isNycRideable,
  nextNycManeuver,
  type Maneuver,
  type Route,
  type RouteSegment,
} from './routing';
import { normalizeNycStreet } from './street-names';

export type Guidance =
  | { kind: 'off-route'; address: string }
  | { kind: 'arrived'; address: string }
  | { kind: 'route'; address: string; meters: number; maneuver: Maneuver };
type Unavailable =
  | { kind: 'address-off-map' }
  | { kind: 'rider-off-map' }
  | { kind: 'unreachable' };
type RiderRoad = RoadLocation & { withinRoad: boolean };
type RoadSnap = NonNullable<ReturnType<typeof nearestRoad>>;
const riderSnapRange = 32;
const alongRoad = Math.SQRT1_2;

function isNearbyRouteEdge(route: readonly RouteSegment[], hit: RoadSnap) {
  let budget = riderSnapRange;
  for (const { edge, start, end } of route) {
    if (edge === hit.edge && Math.abs(hit.s - start) <= budget) return true;
    budget -= Math.abs(end - start);
    if (budget < 0) break;
  }
  return false;
}

function atDestinationOnSameEdge(from: RiderRoad | null, target: RoadLocation) {
  return (
    from !== null &&
    from.withinRoad &&
    from.edge === target.edge &&
    Math.abs(from.s - target.s) <= arrivalMeters
  );
}

export function createNycGuidance(graph: StreetGraph) {
  let destination: { target: RoadLocation; address: string } | undefined;
  let segments: RouteSegment[] = [];
  let revision = 0;
  let nextUpdate = 0;
  let lastOrigin: RiderRoad | null = null;
  let lastYaw = 0;
  let remaining = Infinity;

  function snapDestination(result: Address) {
    const sameStreet = (edge: RoadEdge) =>
      isNycRideable(edge) &&
      normalizeNycStreet(edge.name ?? '') === result.street;
    return (
      nearestRoad(graph, result, 48, sameStreet) ??
      nearestRoad(graph, result, 24, isNycRideable)
    );
  }

  function withinRoad(hit: RoadSnap): boolean {
    const edge = graph.edges[hit.edge];
    // Allow a curbside arrival without requiring the rider to be on the centerline.
    return edge !== undefined && hit.distance <= edge.width / 2 + 3;
  }

  function roadAlignment(edge: number, s: number, yaw: number): number {
    const point: Partial<RoadHit> = {};
    graph.at(edge, s, 0, point);
    return Math.abs(Math.cos((point.yaw ?? NaN) - yaw));
  }

  function alignedAtCrossing(
    rider: RiderPosition,
    hit: RoadSnap,
    route: readonly RouteSegment[],
  ) {
    const edge = graph.edges[hit.edge];
    if (!edge) return null;
    const atFrom = hit.s <= edge.length - hit.s;
    if ((atFrom ? hit.s : edge.length - hit.s) > riderSnapRange) return null;

    const alignment = roadAlignment(hit.edge, hit.s, rider.yaw);
    if (!Number.isFinite(alignment) || alignment >= alongRoad) return null;

    // At an intersection, centerline distance alone can favor the cross street.
    const junction = atFrom ? edge.from : edge.to;
    const aligned = nearestRoad(graph, rider, riderSnapRange, (road) => {
      if (road.index === hit.edge || !isNycRideable(road)) return false;
      const s =
        road.from === junction
          ? 0
          : road.to === junction
            ? road.length
            : undefined;
      return (
        s !== undefined && roadAlignment(road.index, s, rider.yaw) >= alongRoad
      );
    });
    if (!aligned || Math.abs(aligned.y - rider.y) > 5 || !withinRoad(aligned))
      return null;

    // The bike can already be on the planned exit before its heading catches up.
    if (
      withinRoad(hit) &&
      isNearbyRouteEdge(route, hit) &&
      !isNearbyRouteEdge(route, aligned)
    )
      return null;
    return roadAlignment(aligned.edge, aligned.s, rider.yaw) >= alongRoad
      ? aligned
      : null;
  }

  function currentRoad(
    rider: RiderPosition,
    route: readonly RouteSegment[] = [],
  ): RiderRoad | null {
    const nearest = nearestRoad(graph, rider, riderSnapRange, isNycRideable);
    if (!nearest || Math.abs(nearest.y - rider.y) > 5) return null;

    const hit = alignedAtCrossing(rider, nearest, route) ?? nearest;
    return { edge: hit.edge, s: hit.s, withinRoad: withinRoad(hit) };
  }

  function arrive(address: string): Guidance {
    destination = undefined;
    segments = [];
    remaining = 0;
    revision++;
    return { kind: 'arrived', address };
  }

  function guide(
    plan: Route | null,
    yaw: number,
    address: string,
    withinRoad: boolean,
  ): Guidance {
    const maneuver = plan && nextNycManeuver(graph, plan, yaw);
    if (maneuver?.type === 'arrive' && withinRoad) return arrive(address);

    revision++;
    remaining = plan?.meters ?? Infinity;
    if (!plan || !maneuver || maneuver.type === 'arrive') {
      segments = [];
      return { kind: 'off-route', address };
    }

    segments = plan.segments;
    return { kind: 'route', address, meters: plan.meters, maneuver };
  }

  return {
    select(result: Address, rider: RiderPosition): Guidance | Unavailable {
      const end = snapDestination(result);
      if (!end) return { kind: 'address-off-map' };

      const from = currentRoad(rider);
      if (!from) return { kind: 'rider-off-map' };
      if (atDestinationOnSameEdge(from, end)) return arrive(result.address);

      const plan = findNycRoute(graph, from, end);
      if (!plan) return { kind: 'unreachable' };

      destination = { target: end, address: result.address };
      lastOrigin = from;
      lastYaw = rider.yaw;
      return guide(plan, rider.yaw, result.address, from.withinRoad);
    },
    update(
      rider: RiderPosition,
      now: number,
      immediate = false,
    ): Guidance | undefined {
      if (!destination || (!immediate && now < nextUpdate)) return;
      const { target, address } = destination;
      const from = currentRoad(rider, segments);
      if (atDestinationOnSameEdge(from, target)) return arrive(address);

      const approaching = remaining <= 30;
      nextUpdate = now + (approaching ? 150 : 650);
      if (!from && !lastOrigin) return;
      if (
        !immediate &&
        from &&
        from.edge === lastOrigin?.edge &&
        from.withinRoad === lastOrigin.withinRoad &&
        Math.abs(from.s - lastOrigin.s) < (approaching ? 0.5 : 2) &&
        Math.abs(rider.yaw - lastYaw) < 0.14
      )
        return;

      lastOrigin = from;
      lastYaw = rider.yaw;
      return guide(
        from ? findNycRoute(graph, from, target) : null,
        rider.yaw,
        address,
        from?.withinRoad ?? false,
      );
    },
    clear() {
      destination = undefined;
      lastOrigin = null;
      segments = [];
      revision++;
    },
    get segments() {
      return segments;
    },
    get revision() {
      return revision;
    },
  };
}
