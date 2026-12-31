import type { Position } from '../common/geometry';
import { isList, isRecord } from '../common/validation';

export interface SampleRoad {
  edge: number;
  from: number;
  to: number;
  length: number;
  s: number;
}
export interface RideSample extends Position {
  time: number;
  road: SampleRoad | null;
}

type Span = [start: number, end: number];

export function isNycMapId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-z0-9_-]{1,64}$/i.test(id);
}

export function createNycCoverage(saved?: unknown) {
  const visited = new Map<number, Span[]>();
  let meters = 0;
  let revision = 0;

  merge(saved);

  function record(index: number, a: unknown, b: unknown) {
    if (
      !Number.isSafeInteger(index) ||
      index < 0 ||
      index > 1e6 ||
      typeof a !== 'number' ||
      typeof b !== 'number' ||
      !Number.isFinite(a) ||
      !Number.isFinite(b)
    )
      return;

    let start = Math.min(a, b);
    let end = Math.max(a, b);
    if (start < 0 || end > 1e6 || end <= start) return;

    const spans = visited.get(index) ?? [];
    const before = spans.findIndex(([, right]) => right >= start);
    const first = before === -1 ? spans.length : before;
    let next = first;
    let alreadyCovered = 0;
    for (let span = spans[next]; span && span[0] <= end; span = spans[++next]) {
      const [left, right] = span;
      start = Math.min(start, left);
      end = Math.max(end, right);
      alreadyCovered += right - left;
    }

    const added = end - start - alreadyCovered;
    if (added <= 1e-9) return;
    spans.splice(first, next - first, [start, end]);
    visited.set(index, spans);
    meters += added;
    revision++;
  }

  function merge(history: unknown) {
    if (!isRecord(history)) return;
    for (const [id, spans] of Object.entries(history)) {
      const index = Number(id);
      if (String(index) !== id || !isList(spans)) continue;
      for (const span of spans)
        if (isList(span)) record(index, span[0], span[1]);
    }
  }

  return {
    record,
    merge,
    snapshot: () => Object.fromEntries(visited),
    get meters() {
      return meters;
    },
    get revision() {
      return revision;
    },
  };
}

export function createNycRideTracker(savedCoverage?: unknown) {
  const coverage = createNycCoverage(savedCoverage);
  let previous: RideSample | null | undefined;
  let tripMeters = 0;

  function record(road: SampleRoad, a: number, b: number) {
    const clamp = (meters: number) =>
      Math.min(road.length, Math.max(0, meters));
    coverage.record(road.edge, clamp(a), clamp(b));
  }

  function followRoad(
    last: SampleRoad | null,
    current: SampleRoad | null,
    distance: number,
  ) {
    if (!last || !current) return;

    // A nearby projection can jump to a different side of a wide junction.
    const limit = Math.max(distance * 2, distance + 4);
    if (last.edge === current.edge) {
      if (Math.abs(last.s - current.s) <= limit)
        record(current, last.s, current.s);
      return;
    }

    let turn: { exit: number; entry: number; length: number } | undefined;
    for (const [node, exit] of [
      [last.from, 0],
      [last.to, last.length],
    ] as const) {
      const entry =
        node === current.from ? 0 : node === current.to ? current.length : null;
      if (entry === null) continue;
      const length = Math.abs(last.s - exit) + Math.abs(current.s - entry);
      if (length <= limit && (!turn || length < turn.length))
        turn = { exit, entry, length };
    }
    if (!turn) return;

    record(last, last.s, turn.exit);
    record(current, turn.entry, current.s);
  }

  function sample(current: RideSample | null) {
    const last = previous;
    previous = current;
    if (!last || !current) return;

    const elapsed = (current.time - last.time) / 1000;
    const distance = Math.hypot(current.x - last.x, current.z - last.z);
    if (
      elapsed <= 0 ||
      elapsed > 0.5 ||
      distance === 0 ||
      distance > 30 * elapsed + 0.5
    )
      return;

    tripMeters += distance;
    followRoad(last.road, current.road, distance);
  }

  return {
    sample,
    merge: coverage.merge,
    snapshot: coverage.snapshot,
    get tripMeters() {
      return tripMeters;
    },
    get exploredMeters() {
      return coverage.meters;
    },
    get revision() {
      return coverage.revision;
    },
  };
}
