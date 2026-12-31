import { dispatch, events, isLookupRequest, listen } from './common/messages';
import { createNycProgressClient } from './exploration/progress-client';

const nycRideProgress = createNycProgressClient();
let waitingForGame: number | undefined;
let debugRequest = 0;

async function refreshDebugLogging() {
  const request = ++debugRequest;
  const logging: unknown = await chrome.runtime
    .sendMessage({ type: events.getDebugLogging })
    .catch(() => false);
  if (request === debugRequest && nycRideProgress.enabled)
    dispatch(events.debugLogging, logging === true);
}

function requestNycRide(enabled: boolean) {
  window.clearTimeout(waitingForGame);
  if (enabled) {
    nycRideProgress.enable();
    waitingForGame = window.setTimeout(() => requestNycRide(false), 60_000);
    void refreshDebugLogging();
  } else {
    nycRideProgress.disable();
    dispatch(events.debugLogging, false);
  }
  dispatch(events.toggle, enabled);
}

chrome.runtime.onMessage.addListener((message: unknown) => {
  if (message === events.toggle) requestNycRide(!nycRideProgress.enabled);
});
window.addEventListener('pagehide', () => requestNycRide(false));
window.addEventListener('focus', () => {
  if (nycRideProgress.enabled) void refreshDebugLogging();
});

listen(events.state, (active) => {
  if (active !== nycRideProgress.enabled) return;
  window.clearTimeout(waitingForGame);
  void chrome.runtime
    .sendMessage({ type: events.state, active })
    .catch((error: unknown) => {
      console.debug('NYC Ride could not reach the toolbar:', error);
    });
});

for (const [request, response] of [
  [events.find, events.found],
  [events.suggest, events.suggestions],
] as const) {
  listen(request, async (detail) => {
    if (!nycRideProgress.enabled || !isLookupRequest(detail)) return;
    let result: unknown;
    try {
      result = await chrome.runtime.sendMessage({
        type: request,
        query: detail.query,
      });
    } catch {
      result = { error: 'unavailable' };
    }
    if (!nycRideProgress.enabled) return;
    dispatch(response, {
      id: detail.id,
      result: result ?? { error: 'unavailable' },
    });
  });
}
