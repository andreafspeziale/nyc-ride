import { dispatch, events, listen } from '../common/messages';
import { isFiniteNumber, isInteger, isRecord } from '../common/validation';
import {
  createNycRideTracker,
  isNycMapId,
  type RideSample,
  type SampleRoad,
} from './tracker';

function readLegacy(id: string): Record<string, unknown> | undefined {
  try {
    const raw = localStorage.getItem(`nyc-ride:coverage:v1:${id}`);
    const data: unknown = raw === null ? {} : JSON.parse(raw);
    return isRecord(data) ? data : undefined;
  } catch {
    return undefined;
  }
}

function readRoad(road: unknown): SampleRoad | null {
  if (!isRecord(road)) return null;
  const { edge, from, to, length, s } = road;
  const validId = (id: unknown): id is number =>
    isInteger(id) && id >= 0 && id <= 1e6;
  if (
    !validId(edge) ||
    !validId(from) ||
    !validId(to) ||
    !isFiniteNumber(length) ||
    length <= 0 ||
    length > 1e6 ||
    !isFiniteNumber(s)
  )
    return null;
  return { edge, from, to, length, s };
}

function readSample(value: unknown): RideSample | null | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const { x, z, time, road } = value;
  if (!isFiniteNumber(x) || !isFiniteNumber(z) || !isFiniteNumber(time))
    return undefined;
  return { x, z, time, road: readRoad(road) };
}

export function createNycProgressClient() {
  let enabled = false;
  let tracker: ReturnType<typeof createNycRideTracker> | undefined;
  let mapId: string | null = null;
  let legacy: Record<string, unknown> | undefined;
  let needsLoad = false;
  let dirty = false;
  let canSave = true;

  function publish(ride: ReturnType<typeof createNycRideTracker>) {
    dispatch(events.progressStatus, {
      ridden: ride.tripMeters,
      explored: ride.exploredMeters,
      canSave,
    });
  }

  async function flush() {
    if (!tracker || !mapId || (!needsLoad && !dirty)) return;
    const ride = tracker;
    const loading = needsLoad;
    const saving = dirty;
    // shortcut: send the whole snapshot until serialization is a measured cost.
    const coverage = saving ? ride.snapshot() : undefined;
    needsLoad = dirty = false;

    try {
      const result: unknown = await chrome.runtime.sendMessage({
        type: events.syncProgress,
        mapId,
        coverage,
        legacy: loading ? legacy : undefined,
      });
      if (!isRecord(result) || !isRecord(result.coverage))
        throw new Error('Progress storage unavailable');

      ride.merge(result.coverage);
      if (loading) legacy = undefined;
      canSave = true;
    } catch {
      needsLoad ||= loading;
      dirty ||= saving;
      canSave = false;
    }
    publish(ride);
  }

  function start(id: unknown) {
    if (!tracker) {
      tracker = createNycRideTracker();
      mapId = isNycMapId(id) ? id : null;
      canSave = needsLoad = Boolean(mapId);
      if (mapId) legacy = readLegacy(mapId);
      void flush();
    }
    publish(tracker);
  }

  listen(events.progress, (detail) => {
    if (!enabled || !isRecord(detail)) return;
    if (detail.type === 'start') return start(detail.mapId);
    if (!tracker) return;

    if (detail.type === 'sample') {
      const sample = readSample(detail.value);
      if (sample === undefined) return;
      const before = tracker.revision;
      tracker.sample(sample);
      dirty ||= tracker.revision !== before;
      publish(tracker);
    } else if (detail.type === 'interrupt') {
      tracker.sample(null);
      void flush();
    } else if (detail.type === 'flush') {
      void flush();
    }
  });

  function disable() {
    enabled = false;
    tracker?.sample(null);
    void flush();
  }

  return {
    get enabled() {
      return enabled;
    },
    enable() {
      enabled = true;
    },
    disable,
  };
}
