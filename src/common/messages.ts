import { isInteger, isRecord } from './validation';

export const events = {
  toggle: 'nyc-ride:toggle',
  state: 'nyc-ride:state',
  getDebugLogging: 'nyc-ride:get-debug-logging',
  debugLogging: 'nyc-ride:debug-logging',
  progress: 'nyc-ride:progress',
  progressStatus: 'nyc-ride:progress-status',
  syncProgress: 'nyc-ride:sync-progress',
  find: 'nyc-ride:find-address',
  found: 'nyc-ride:address-result',
  suggest: 'nyc-ride:suggest-addresses',
  suggestions: 'nyc-ride:address-suggestions',
} as const;

export function listen(name: string, receive: (detail: unknown) => void): void {
  document.addEventListener(name, (event) => {
    if ('detail' in event) receive(event.detail);
  });
}

export function dispatch(name: string, detail: unknown): void {
  document.dispatchEvent(new CustomEvent(name, { detail }));
}

export function isLookupRequest(
  value: unknown,
): value is { id: number; query: string } {
  return (
    isRecord(value) && isInteger(value.id) && typeof value.query === 'string'
  );
}
