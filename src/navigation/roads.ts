import type { GroundPosition, Position } from '../common/geometry';

export interface RoadLocation {
  edge: number;
  s: number;
}
export interface RoadHit extends RoadLocation, GroundPosition {
  distance: number;
  yaw: number;
}
export interface RoadEdge {
  index: number;
  from: number;
  to: number;
  length: number;
  width: number;
  bikes: boolean;
  tunnel?: boolean;
  lanesForward?: unknown;
  lanesBack?: unknown;
  strips?: unknown;
  name?: string;
  points: ArrayLike<number>;
}
export interface StreetGraph {
  edges: readonly RoadEdge[];
  nodes: readonly { edges: readonly number[] }[];
  nearest(
    x: number,
    z: number,
    range: number,
    out: Partial<RoadHit>,
    accept: (edge: RoadEdge) => boolean,
  ): boolean;
  within(x: number, z: number, radius: number, out: number[]): number;
  at(edge: number, along: number, offset: number, out: Partial<RoadHit>): void;
}

export function nearestRoad(
  graph: StreetGraph,
  position: Position,
  range: number,
  accept: (edge: RoadEdge) => boolean,
) {
  const hit: Partial<RoadHit> = {};
  if (!graph.nearest(position.x, position.z, range, hit, accept)) return null;
  const { edge, s, y, distance } = hit;
  if (edge === undefined || s === undefined || y === undefined) return null;
  return { edge, s, y, distance: distance ?? Infinity };
}
