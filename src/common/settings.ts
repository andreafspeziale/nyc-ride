export const debugLoggingKey = 'nyc-ride:debug-logging';

export async function readDebugLogging(): Promise<boolean> {
  const settings: Record<string, unknown> =
    await chrome.storage.local.get(debugLoggingKey);
  return settings[debugLoggingKey] === true;
}
