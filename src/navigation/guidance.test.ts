import assert from 'node:assert/strict';
import { test } from 'bun:test';
import type { RiderPosition } from '../common/geometry';
import type { Address } from './address';
import { createNycGuidance, type Guidance } from './guidance';
import type { Maneuver } from './routing';
import type { RoadEdge, StreetGraph } from './roads';

type TestEdge = RoadEdge & {
  yaw: number;
  x: number;
  z: number;
  dx: number;
  dz: number;
};
type TestGraph = StreetGraph & {
  edges: TestEdge[];
  nodes: { edges: number[] }[];
};
type Navigation = ReturnType<typeof createNycGuidance>;

function assertRoute(
  result: ReturnType<Navigation['select']> | ReturnType<Navigation['update']>,
): asserts result is Extract<Guidance, { kind: 'route' }> {
  assert.equal(result?.kind, 'route');
}

function assertTurn(
  maneuver: Maneuver,
): asserts maneuver is Extract<Maneuver, { type: 'left' | 'right' }> {
  assert.ok(maneuver.type === 'left' || maneuver.type === 'right');
}

function street(): TestGraph {
  const edge: TestEdge = {
    index: 0,
    from: 0,
    to: 1,
    length: 100,
    width: 10,
    bikes: true,
    name: 'Bedford Street',
    points: [],
    yaw: Math.PI / 2,
    x: 0,
    z: 0,
    dx: 100,
    dz: 0,
  };
  return {
    edges: [edge],
    nodes: [{ edges: [0] }, { edges: [0] }],
    nearest(x, z, range, hit, predicate) {
      if (Math.abs(z) > range || !predicate(edge)) return false;
      Object.assign(hit, { edge: 0, s: x, y: 0, distance: Math.abs(z) });
      return true;
    },
    within: () => 0,
    at(_index, _s, _offset, point) {
      point.yaw = Math.PI / 2;
    },
  };
}

function oneWayWithDetour(): TestGraph {
  const graph = street();
  const first = graph.edges[0];
  assert.ok(first);
  Object.assign(first, { lanesForward: 1, lanesBack: 0 });
  graph.edges.push({
    index: 1,
    from: 1,
    to: 0,
    length: 200,
    width: 10,
    bikes: true,
    points: [],
    yaw: Math.PI / 2,
    x: 0,
    z: 0,
    dx: 200,
    dz: 0,
    lanesForward: 1,
    lanesBack: 0,
  });
  for (const node of graph.nodes) node.edges.push(1);
  return graph;
}

function avenueCrossing(): TestGraph {
  const points: readonly (readonly [number, number])[] = [
    [0, 40],
    [0, 0],
    [0, -100],
    [80, 0],
    [80, -100],
    [-80, 0],
    [-80, -100],
  ];
  const roads: readonly (readonly [number, number, string])[] = [
    [0, 1, '6th Avenue'],
    [1, 2, '6th Avenue'],
    [1, 3, 'West 16th Street'],
    [3, 4, '5th Avenue'],
    [2, 4, 'West 32nd Street'],
    [1, 5, 'West 16th Street'],
    [5, 6, '7th Avenue'],
    [6, 2, 'West 32nd Street'],
  ];
  const nodes = points.map(() => ({ edges: [] as number[] }));
  const edges = roads.map(([from, to, name], index): TestEdge => {
    const start = points[from];
    const end = points[to];
    if (!start || !end) throw new Error('Missing synthetic map node');
    const [x, z] = start;
    const [endX, endZ] = end;
    const dx = endX - x;
    const dz = endZ - z;
    const length = Math.hypot(dx, dz);
    nodes[from]?.edges.push(index);
    nodes[to]?.edges.push(index);
    return {
      index,
      from,
      to,
      name,
      length,
      width: name === '6th Avenue' ? 26 : 10,
      bikes: true,
      points: [],
      yaw: Math.atan2(dx, -dz),
      x,
      z,
      dx,
      dz,
      lanesForward: 1,
      lanesBack: name === 'West 32nd Street' ? 1 : 0,
    };
  });

  return {
    nodes,
    edges,
    nearest(x, z, range, hit, predicate) {
      let best = range;
      for (const edge of edges) {
        if (!predicate(edge)) continue;
        const t = Math.max(
          0,
          Math.min(
            1,
            ((x - edge.x) * edge.dx + (z - edge.z) * edge.dz) /
              edge.length ** 2,
          ),
        );
        const distance = Math.hypot(
          x - edge.x - t * edge.dx,
          z - edge.z - t * edge.dz,
        );
        if (distance >= best) continue;
        best = distance;
        Object.assign(hit, {
          edge: edge.index,
          s: t * edge.length,
          y: 0,
          distance,
        });
      }
      return best < range;
    },
    within: () => 0,
    at(index, _s, _offset, point) {
      const edge = edges[index];
      if (edge) point.yaw = edge.yaw;
    },
  };
}

const address: Address = {
  x: 90,
  z: 0,
  street: 'BEDFORD ST',
  address: '90 Bedford Street',
};
const rider = (x: number, z = 0): RiderPosition => ({
  x,
  z,
  y: 0,
  yaw: Math.PI / 2,
});
const acrossTown: Address = {
  x: 60,
  z: -100,
  street: 'W 32 ST',
  address: '60 West 32nd Street',
};
const north = (x: number, z: number): RiderPosition => ({ x, z, y: 0, yaw: 0 });

test('guidance clears a lost route, rejoins the street, and stops drawing after arrival', () => {
  const guidance = createNycGuidance(street());

  const initial = guidance.select(address, rider(20));
  assertRoute(initial);
  assert.equal(initial.meters, 70);
  const lost = guidance.update(rider(30, 100), 1000);
  assert.equal(lost?.kind, 'off-route');
  assert.deepEqual(guidance.segments, []);
  const rejoined = guidance.update(rider(42), 1700);
  assertRoute(rejoined);
  assert.equal(rejoined.meters, 48);
  const arrived = guidance.update(rider(81), 2400);
  assert.equal(arrived?.kind, 'arrived');

  assert.deepEqual(guidance.segments, []);
  assert.equal(guidance.update(rider(51), 3100), undefined);
});

test('detects arrival between normal route refreshes when approaching the destination', () => {
  const guidance = createNycGuidance(street());
  guidance.select(address, rider(66));
  const approach = guidance.update(rider(72), 1000);
  assertRoute(approach);
  assert.equal(approach.meters, 18);

  assert.equal(guidance.update(rider(79), 1200)?.kind, 'arrived');
});

test('does not arrive from the side and recognizes a return at the same point along the road', () => {
  const guidance = createNycGuidance(street());
  guidance.select(address, rider(60));

  assert.equal(guidance.update(rider(82, 25), 1000)?.kind, 'off-route');
  assert.equal(guidance.update(rider(82, 7), 1200)?.kind, 'arrived');
  assert.deepEqual(guidance.segments, []);
});

test('select recognizes a nearby destination already passed on a one-way street', () => {
  const guidance = createNycGuidance(oneWayWithDetour());
  const target: Address = { ...address, x: 60 };

  assert.equal(guidance.select(target, rider(63)).kind, 'arrived');
  assert.equal(guidance.select(target, rider(72, 8)).kind, 'arrived');
  const detour = guidance.select(target, rider(73));
  assertRoute(detour);
  assert.equal(detour.meters, 287);
});

test('update recognizes arrival at the limit without waiting for more longitudinal motion', () => {
  const guidance = createNycGuidance(oneWayWithDetour());
  const target: Address = { ...address, x: 60 };
  guidance.select(target, rider(30));

  const detour = guidance.update(rider(73), 1000);
  assertRoute(detour);
  assert.equal(detour.meters, 287);
  assert.equal(guidance.update(rider(72), 1200)?.kind, 'arrived');
  assert.deepEqual(guidance.segments, []);
});

test('past the destination, arrival still requires the bike to be within the road margin', () => {
  const guidance = createNycGuidance(oneWayWithDetour());
  const target: Address = { ...address, x: 60 };

  const outside = guidance.select(target, rider(63, 8.1));
  assertRoute(outside);
  assert.equal(guidance.update(rider(63, 8), 1000)?.kind, 'arrived');
});

for (const [side, x] of [
  ['east', 5],
  ['west', -13],
] as const) {
  test(`a nearer one-way side street does not reroute northbound riders on the ${side} side of the avenue`, () => {
    const guidance = createNycGuidance(avenueCrossing());
    const initial = guidance.select(acrossTown, north(x, 25));
    assertRoute(initial);

    for (const [z, time, edge, meters] of [
      [1, 1000, 0, 101],
      [-2, 1700, 1, 98],
    ] as const) {
      const result = guidance.update(north(x, z), time);
      assertRoute(result);

      assert.equal(result.maneuver.type, 'right');
      assert.equal(result.maneuver.street, 'West 32nd Street');
      assert.equal(result.maneuver.meters, meters);
      assert.equal(guidance.segments[0]?.edge, edge);
    }
  });
}

test('keeps a nearby planned exit instead of snapping to a straight continuation off route', () => {
  const graph = avenueCrossing();
  const west16th = graph.edges[5];
  assert.ok(west16th);
  west16th.lanesBack = 1;
  const guidance = createNycGuidance(graph);
  const approach = guidance.select(acrossTown, rider(-20));
  assertRoute(approach);
  assertTurn(approach.maneuver);
  assert.equal(approach.maneuver.street, '6th Avenue');

  const atTurn: RiderPosition = { ...rider(2, -5), yaw: (2 * Math.PI) / 3 };
  const turned = guidance.update(atTurn, 1000, true);
  assertRoute(turned);
  assertTurn(turned.maneuver);
  assert.equal(guidance.segments[0]?.edge, 1);
  assert.equal(turned.maneuver.street, 'West 32nd Street');
  assert.equal(turned.maneuver.meters, 95);
  guidance.update(atTurn, 1100, true);
  assert.equal(guidance.segments[0]?.edge, 1);

  const leftRoute = guidance.update(rider(20, -1), 1200, true);
  assertRoute(leftRoute);
  assertTurn(leftRoute.maneuver);
  assert.equal(guidance.segments[0]?.edge, 2);
  assert.equal(leftRoute.maneuver.street, '5th Avenue');
});

test('keeps the imminent turn visible when the aligned approach is still on route', () => {
  const guidance = createNycGuidance(avenueCrossing());
  guidance.select(acrossTown, north(5, -80));

  const approach = guidance.update(north(5, -98), 1000, true);
  assertRoute(approach);
  assertTurn(approach.maneuver);
  assert.equal(guidance.segments[0]?.edge, 1);
  assert.equal(approach.maneuver.street, 'West 32nd Street');
  assert.equal(approach.maneuver.meters, 2);

  const turned = guidance.update(rider(5, -99), 1100, true);
  assertRoute(turned);
  assert.equal(guidance.segments[0]?.edge, 4);
  assert.equal(turned.maneuver.type, 'straight');
});

test('recognizes arrival just past the destination on a planned corner turn', () => {
  const guidance = createNycGuidance(avenueCrossing());
  const target: Address = {
    x: 6,
    z: 0,
    street: 'W 16 ST',
    address: '6 West 16th Street',
  };
  guidance.select(target, north(0, 22));

  const arrived = guidance.update(
    { ...north(7, -2), yaw: Math.PI / 6 },
    1000,
    true,
  );

  assert.equal(arrived?.kind, 'arrived');
  assert.deepEqual(guidance.segments, []);
});

test('guidance snaps to the side street when the rider really turns or leaves the avenue', () => {
  const guidance = createNycGuidance(avenueCrossing());
  guidance.select(acrossTown, north(5, 25));

  const turned = guidance.update(rider(5, 1), 1000);
  assertRoute(turned);
  assertTurn(turned.maneuver);
  assert.equal(turned.maneuver.street, '5th Avenue');
  assert.equal(guidance.segments[0]?.edge, 2);

  const farther = guidance.update(north(20, 1), 1700);
  assertRoute(farther);
  assertTurn(farther.maneuver);
  assert.equal(farther.maneuver.street, '5th Avenue');
  assert.equal(guidance.segments[0]?.edge, 2);
});

test('an unsuitable address or starting position does not start guidance', () => {
  const guidance = createNycGuidance(street());

  assert.equal(
    guidance.select({ ...address, z: 100 }, rider(20)).kind,
    'address-off-map',
  );
  assert.equal(guidance.select(address, rider(20, 100)).kind, 'rider-off-map');

  assert.deepEqual(guidance.segments, []);
});
