import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { findNycRoute, nextNycManeuver } from './routing';
import type { RoadEdge, RoadLocation, StreetGraph } from './roads';

type RoadFixture = Pick<RoadEdge, 'from' | 'to' | 'length'> &
  Partial<Omit<RoadEdge, 'index' | 'from' | 'to' | 'length'>> & {
    yaw: number;
  };

type TestEdge = RoadEdge & { yaw: number };
type TestGraph = StreetGraph & {
  edges: TestEdge[];
  nodes: { edges: number[] }[];
};

function streetGraph(roads: readonly RoadFixture[]): TestGraph {
  const nodeCount =
    1 + Math.max(...roads.flatMap(({ from, to }) => [from, to]));
  const nodes = Array.from({ length: nodeCount }, () => ({
    edges: [] as number[],
  }));
  const edges = roads.map((road, index): TestEdge => ({
    ...road,
    index,
    width: road.width ?? 10,
    bikes: road.bikes ?? true,
    points: road.points ?? [],
  }));
  for (const edge of edges) {
    nodes[edge.from]?.edges.push(edge.index);
    nodes[edge.to]?.edges.push(edge.index);
  }

  const graph: TestGraph = {
    nodes,
    edges,
    nearest: () => false,
    within: () => 0,
    at(index, _along, _offset, hit) {
      const edge = edges[index];
      if (edge) hit.yaw = edge.yaw;
    },
  };
  return graph;
}

function city(): TestGraph {
  return streetGraph([
    { from: 0, to: 1, length: 100, name: 'Perry Street', yaw: 0 },
    {
      from: 1,
      to: 2,
      length: 80,
      name: 'Bedford Street',
      yaw: Math.PI / 2,
    },
    { from: 1, to: 3, length: 4, tunnel: true, yaw: 0 },
    { from: 3, to: 2, length: 4, bikes: false, yaw: 0 },
    { from: 3, to: 4, length: 30, name: 'Isolated Street', yaw: 0 },
  ]);
}

test('routes to an exact position on a road, not just to the nearest intersection', () => {
  const graph = city();
  const route = findNycRoute(graph, { edge: 0, s: 60 }, { edge: 1, s: 20 });

  assert.deepEqual(route, {
    meters: 60,
    segments: [
      { edge: 0, start: 60, end: 100 },
      { edge: 1, start: 0, end: 20 },
    ],
  });
  assert.ok(route);
  assert.deepEqual(nextNycManeuver(graph, route, 0), {
    type: 'right',
    meters: 40,
    degrees: 90,
    exitHeadingErrorDegrees: 90,
    street: 'Bedford Street',
  });
});

test('can start in either direction and does not route through tunnels or roads closed to bikes', () => {
  const graph = city();
  const route = findNycRoute(graph, { edge: 1, s: 20 }, { edge: 0, s: 60 });
  const onSameStreet = findNycRoute(
    graph,
    { edge: 0, s: 40 },
    { edge: 0, s: 20 },
  );
  const atDestination = findNycRoute(
    graph,
    { edge: 1, s: 15 },
    { edge: 1, s: 20 },
  );

  assert.ok(route);
  assert.equal(route.meters, 60);
  assert.deepEqual(nextNycManeuver(graph, route, -Math.PI / 2), {
    type: 'left',
    meters: 20,
    degrees: -90,
    exitHeadingErrorDegrees: -90,
    street: 'Perry Street',
  });
  assert.ok(onSameStreet);
  assert.deepEqual(nextNycManeuver(graph, onSameStreet, 0), {
    type: 'turn-around',
    meters: 0,
  });
  assert.ok(atDestination);
  assert.deepEqual(nextNycManeuver(graph, atDestination, Math.PI / 2), {
    type: 'arrive',
    meters: 5,
  });
  assert.equal(
    findNycRoute(graph, { edge: 0, s: 10 }, { edge: 4, s: 10 }),
    null,
  );
});

test('uses a legal loop for a destination behind the rider on a one-way street', () => {
  const graph = streetGraph([
    { from: 0, to: 1, length: 100, lanesForward: 1, lanesBack: 0, yaw: 0 },
    { from: 1, to: 2, length: 40, lanesForward: 1, lanesBack: 0, yaw: 0 },
    { from: 0, to: 2, length: 30, lanesForward: 0, lanesBack: 1, yaw: 0 },
  ]);
  const rider: RoadLocation = { edge: 0, s: 60 };
  const behind: RoadLocation = { edge: 0, s: 20 };

  assert.deepEqual(findNycRoute(graph, rider, behind), {
    meters: 130,
    segments: [
      { edge: 0, start: 60, end: 100 },
      { edge: 1, start: 0, end: 40 },
      { edge: 2, start: 30, end: 0 },
      { edge: 0, start: 0, end: 20 },
    ],
  });

  const returnRoad = graph.edges[2];
  assert.ok(returnRoad);
  Object.assign(returnRoad, { lanesForward: 1, lanesBack: 0 });
  assert.equal(findNycRoute(graph, rider, behind), null);
});

test('respects one-way traffic on the start and destination portions of a route', () => {
  const graph = city();
  const perry: RoadLocation = { edge: 0, s: 60 };
  const bedford: RoadLocation = { edge: 1, s: 20 };
  const perryRoad = graph.edges[0];
  assert.ok(perryRoad);
  Object.assign(perryRoad, { lanesForward: 1, lanesBack: 0 });

  const forward = findNycRoute(graph, perry, bedford);
  assert.ok(forward);
  assert.equal(forward.meters, 60);
  assert.equal(findNycRoute(graph, bedford, perry), null);

  perryRoad.lanesBack = 1;
  const bedfordRoad = graph.edges[1];
  assert.ok(bedfordRoad);
  Object.assign(bedfordRoad, { lanesForward: 1, lanesBack: 0 });
  assert.equal(findNycRoute(graph, bedford, perry), null);
  assert.equal(findNycRoute(graph, { edge: 2, s: 2 }, perry), null);
  assert.equal(findNycRoute(graph, bedford, { edge: 3, s: 2 }), null);
});

test('an exact junction needs no travel along the road its point is snapped to', () => {
  const graph = city();
  const perryJunction: RoadLocation = { edge: 0, s: 100 };
  const bedfordJunction: RoadLocation = { edge: 1, s: 0 };
  const perry: RoadLocation = { edge: 0, s: 60 };
  const perryRoad = graph.edges[0];
  const bedfordRoad = graph.edges[1];
  assert.ok(perryRoad && bedfordRoad);
  Object.assign(perryRoad, { lanesForward: 1, lanesBack: 0 });
  Object.assign(bedfordRoad, { lanesForward: 0, lanesBack: 1 });

  assert.deepEqual(findNycRoute(graph, perryJunction, bedfordJunction), {
    meters: 0,
    segments: [],
  });
  assert.deepEqual(findNycRoute(graph, perry, bedfordJunction), {
    meters: 40,
    segments: [{ edge: 0, start: 60, end: 100 }],
  });

  Object.assign(perryRoad, { lanesForward: 0, lanesBack: 1 });
  Object.assign(bedfordRoad, { lanesForward: 1, lanesBack: 0 });
  assert.deepEqual(findNycRoute(graph, bedfordJunction, perry), {
    meters: 40,
    segments: [{ edge: 0, start: 100, end: 60 }],
  });
});

test('allows a bike strip in the requested direction to override one-way traffic', () => {
  const graph = city();
  const edge = graph.edges[0];
  assert.ok(edge);
  const ahead: RoadLocation = { edge: 0, s: 60 };
  const behind: RoadLocation = { edge: 0, s: 20 };
  Object.assign(edge, {
    lanesForward: 1,
    lanesBack: 0,
    bikeSide: -1,
    strips: [
      { kind: 1, dir: -1 },
      { kind: 2, dir: 1 },
    ],
  });

  assert.equal(findNycRoute(graph, ahead, behind), null);
  for (const dir of [-1, 0] as const) {
    edge.strips = [{ kind: 2, dir }];
    const route = findNycRoute(graph, ahead, behind);
    assert.ok(route);
    assert.equal(route.meters, 40);
  }

  Object.assign(edge, {
    lanesForward: 0,
    lanesBack: 1,
    strips: [{ kind: 2, dir: 1 }],
  });
  const counterflow = findNycRoute(graph, behind, ahead);
  assert.ok(counterflow);
  assert.equal(counterflow.meters, 40);
});

test('keeps unknown directions bidirectional but uses known bike-only directions', () => {
  const graph = city();
  const edge = graph.edges[0];
  assert.ok(edge);
  const ahead: RoadLocation = { edge: 0, s: 60 };
  const behind: RoadLocation = { edge: 0, s: 20 };

  edge.lanesForward = 1;
  const unknownReverse = findNycRoute(graph, ahead, behind);
  assert.ok(unknownReverse);
  assert.equal(unknownReverse.meters, 40);

  delete edge.lanesForward;
  edge.strips = [{ kind: 2, dir: 1 }];
  const bikeOnlyForward = findNycRoute(graph, behind, ahead);
  assert.ok(bikeOnlyForward);
  assert.equal(bikeOnlyForward.meters, 40);
  assert.equal(findNycRoute(graph, ahead, behind), null);

  Object.assign(edge, {
    lanesForward: 0,
    lanesBack: 0,
    strips: [{ kind: 2, dir: 9 }],
  });
  const unknownAhead = findNycRoute(graph, ahead, behind);
  const unknownBack = findNycRoute(graph, behind, ahead);
  assert.ok(unknownAhead && unknownBack);
  assert.equal(unknownAhead.meters, 40);
  assert.equal(unknownBack.meters, 40);

  edge.strips = [{ kind: 2, dir: -1 }];
  const knownBack = findNycRoute(graph, ahead, behind);
  assert.ok(knownBack);
  assert.equal(knownBack.meters, 40);
  assert.equal(findNycRoute(graph, behind, ahead), null);
});

const radians = (degrees: number) => (degrees * Math.PI) / 180;

for (const [type, approach, exit, aligned, error] of [
  ['right', 78, 155, 156, -1],
  ['left', 81, 17, 17, 0],
] as const) {
  test(`the ${type} turn remains on the route after the bike has aligned with its exit`, () => {
    const graph = city();
    const approachRoad = graph.edges[0];
    const exitRoad = graph.edges[1];
    assert.ok(approachRoad && exitRoad);
    approachRoad.yaw = radians(approach);
    exitRoad.yaw = radians(exit);
    const route = findNycRoute(graph, { edge: 0, s: 98 }, { edge: 1, s: 20 });
    assert.ok(route);

    const before = nextNycManeuver(graph, route, radians(approach));
    const after = nextNycManeuver(graph, route, radians(aligned));

    assert.equal(before.type, type);
    assert.equal(before.degrees, exit - approach);
    assert.equal(before.exitHeadingErrorDegrees, exit - approach);
    assert.deepEqual(after, { ...before, exitHeadingErrorDegrees: error });
  });
}

test('exit heading error takes the short signed path across ±180 degrees', () => {
  const graph = city();
  const route = findNycRoute(graph, { edge: 0, s: 98 }, { edge: 1, s: 20 });
  assert.ok(route);
  const perry = graph.edges[0];
  const bedford = graph.edges[1];
  assert.ok(perry && bedford);

  perry.yaw = radians(119);
  bedford.yaw = radians(-179);
  const right = nextNycManeuver(graph, route, radians(179));
  assert.equal(right.type, 'right');
  assert.equal(right.exitHeadingErrorDegrees, 2);

  perry.yaw = radians(-119);
  bedford.yaw = radians(179);
  const left = nextNycManeuver(graph, route, radians(-179));
  assert.equal(left.type, 'left');
  assert.equal(left.exitHeadingErrorDegrees, -2);
});
