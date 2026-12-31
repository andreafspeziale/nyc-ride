import { events } from './common/messages';
import { readDebugLogging } from './common/settings';
import { isList, isRecord } from './common/validation';
import { createNycProgressStore } from './exploration/progress-store';
import { isNycMapId } from './exploration/tracker';
import {
  findNycAddress,
  readAddressShard,
  suggestNycAddresses,
} from './navigation/address';

const progressStorage = chrome.storage.local;
void progressStorage
  .setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })
  .catch((error: unknown) => {
    console.debug('NYC Ride could not restrict extension storage:', error);
  });
const syncProgress = createNycProgressStore(progressStorage);
const manifest = chrome.runtime.getManifest();
const gameOrigins = new Set(
  (manifest.content_scripts ?? []).flatMap((script) =>
    (script.matches ?? []).map((match) => new URL(match).origin),
  ),
);
const offTitle =
  manifest.manifest_version === 3
    ? (manifest.action?.default_title ?? 'NYC Ride — Off')
    : 'NYC Ride — Off';

function gameOrigin({
  tab,
  frameId,
  url,
}: chrome.runtime.MessageSender): string | null {
  if (frameId !== 0 || tab?.id == null || !url) return null;
  try {
    const { origin } = new URL(url);
    return gameOrigins.has(origin) ? origin : null;
  } catch {
    return null;
  }
}

async function readAddressData(path: string): Promise<unknown> {
  const response = await fetch(chrome.runtime.getURL(`data/${path}`));
  if (!response.ok) throw new Error('Local address index unavailable');
  const data: unknown = await response.json();
  return data;
}

async function loadAddressShard(letter: string) {
  return readAddressShard(await readAddressData(`addresses/${letter}.json`));
}

let streetDirectory: Promise<string[]> | undefined;

function loadStreetDirectory() {
  return (streetDirectory ??= readAddressData('streets.json')
    .then((value) => {
      if (!isList(value)) throw new Error('Invalid street directory');
      return value.filter(
        (street): street is string => typeof street === 'string',
      );
    })
    .catch((error: unknown) => {
      streetDirectory = undefined;
      throw error;
    }));
}

chrome.action.onClicked.addListener(({ id }) => {
  if (id == null) return;
  // Tabs outside the game do not have a receiver.
  void chrome.tabs
    .sendMessage(id, events.toggle, { frameId: 0 })
    .catch(() => {});
});

chrome.runtime.onMessage.addListener(
  (message: unknown, sender, reply: (response: unknown) => void) => {
    const origin = gameOrigin(sender);
    if (!origin || !isRecord(message)) return;
    if (message.type === events.getDebugLogging) {
      void readDebugLogging().then(reply, () => reply(false));
      return true;
    }
    if (message.type === events.syncProgress) {
      const { mapId, coverage, legacy } = message;
      if (
        !isNycMapId(mapId) ||
        [coverage, legacy].some(
          (value) => value !== undefined && !isRecord(value),
        )
      )
        return;
      const key = `nyc-ride:coverage:v2:${origin}:${mapId}`;
      void syncProgress(key, { coverage, legacy }).then(
        (coverage) => reply({ coverage }),
        () => reply({ error: 'unavailable' }),
      );
      return true;
    }
    if (message.type === events.find || message.type === events.suggest) {
      if (typeof message.query !== 'string') return;
      const lookup =
        message.type === events.find
          ? findNycAddress(message.query, loadAddressShard)
          : suggestNycAddresses(
              message.query,
              loadStreetDirectory,
              loadAddressShard,
            );
      void lookup.then(reply, () => reply({ error: 'unavailable' }));
      return true;
    }
    if (message.type !== events.state || typeof message.active !== 'boolean')
      return;

    const { active } = message;
    const title = active ? 'NYC Ride — On (click to turn off)' : offTitle;
    // Chrome clears tab-specific action state when the tab navigates.
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    void Promise.all([
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#5F6368' }),
      chrome.action.setBadgeTextColor({ tabId, color: '#FFFFFF' }),
      chrome.action.setBadgeText({ tabId, text: active ? 'ON' : '' }),
      chrome.action.setTitle({ tabId, title }),
    ]).catch((error: unknown) =>
      console.debug('NYC Ride could not update the toolbar:', error),
    );
  },
);
