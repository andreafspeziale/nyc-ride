import { isRecord } from '../common/validation';
import { createNycCoverage } from './tracker';

interface ProgressStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export function createNycProgressStore(storage: ProgressStorage) {
  let pending = Promise.resolve();

  return function sync(
    key: string,
    { coverage, legacy }: { coverage?: unknown; legacy?: unknown },
  ) {
    const operation = pending.then(async () => {
      const saved = (await storage.get(key))[key];
      const merged = createNycCoverage(
        isRecord(saved) ? saved.coverage : undefined,
      );
      const before = merged.revision;

      // A tab left open during an upgrade can still write the old format.
      merged.merge(legacy);
      merged.merge(coverage);
      const snapshot = merged.snapshot();
      if (merged.revision !== before) {
        await storage.set({ [key]: { coverage: snapshot } });
      }
      return snapshot;
    });

    // Chrome storage has no atomic read/merge/write operation across tabs.
    pending = operation.then(
      () => {},
      () => {},
    );
    return operation;
  };
}
