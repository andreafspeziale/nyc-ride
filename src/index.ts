import { dispatch, events, listen } from './common/messages';
import { isFiniteNumber, isRecord } from './common/validation';
import type { RideSample } from './exploration/tracker';
import { createNycNavigation } from './navigation/navigation';
import { createAgentRiding } from './riding/agent-riding';
import { findNycGame } from './riding/game';

type Game = NonNullable<ReturnType<typeof findNycGame>>;
type Progress =
  | { type: 'sample'; value: RideSample | null }
  | { type: 'start'; mapId: string | null }
  | { type: 'flush' | 'interrupt' };

(() => {
  const meters = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 });
  const kilometers = new Intl.NumberFormat('en-US', {
    maximumFractionDigits: 2,
  });

  function formatDistance(distance: number) {
    return distance < 1000
      ? `${meters.format(Math.floor(distance))} m`
      : `${kilometers.format(distance / 1000)} km`;
  }

  function reportProgress(detail: Progress) {
    dispatch(events.progress, detail);
  }

  let debugLogging = false;

  function createSession(game: Game) {
    const stats = document.createElement('span');
    stats.className = 'nyc-ride-stats';
    const navigation = createNycNavigation(
      game.graph,
      game.currentRider,
      formatDistance,
    );
    const layer = game.routeLayer(navigation);
    const agent = createAgentRiding(game, navigation, () => debugLogging);
    if (agent) navigation.actions.prepend(agent.button);
    let saveTimer: number | undefined;
    let updateTimer: number | undefined;

    listen(events.progressStatus, (detail) => {
      if (
        !isRecord(detail) ||
        !isFiniteNumber(detail.ridden) ||
        !isFiniteNumber(detail.explored)
      )
        return;
      const suffix = detail.canSave ? '' : ' · Progress not saved';
      const text = `${formatDistance(detail.ridden)} ridden · ${formatDistance(detail.explored)} explored${suffix}`;
      if (stats.textContent !== text) stats.textContent = text;
    });

    function update() {
      const time = performance.now();
      const value = game.sample(time, document.hidden);
      reportProgress({ type: 'sample', value });
      if (value) navigation.update(time);
      layer.paint();
    }

    function interrupt() {
      reportProgress({ type: 'interrupt' });
    }

    game.onRideInterrupt(interrupt);
    document.addEventListener('visibilitychange', interrupt);

    return {
      resume() {
        game.line.append(stats, navigation.node);
        layer.mount();
        reportProgress({ type: 'start', mapId: game.mapId });
        saveTimer = window.setInterval(
          () => reportProgress({ type: 'flush' }),
          1000,
        );
        updateTimer = window.setInterval(update, 100);
        update();
      },
      pause() {
        window.clearInterval(saveTimer);
        window.clearInterval(updateTimer);
        interrupt();
        agent?.turnOff();
        navigation.suspend();
        navigation.node.remove();
        stats.remove();
        layer.unmount();
      },
    };
  }

  let enabled = false;
  let session: ReturnType<typeof createSession> | undefined;
  let waiting: number | undefined;

  function reportActive(active: boolean) {
    dispatch(events.state, active);
  }

  function connect() {
    if (!session) {
      const game = findNycGame(window);
      if (!game) return false;
      session = createSession(game);
    }

    window.clearInterval(waiting);
    session.resume();
    reportActive(true);
    return true;
  }

  function setEnabled(next: boolean) {
    if (enabled === next) return;
    enabled = next;

    if (enabled) {
      if (!connect()) waiting = window.setInterval(connect, 250);
      return;
    }

    window.clearInterval(waiting);
    session?.pause();
    reportActive(false);
  }

  listen(events.debugLogging, (detail) => {
    debugLogging = detail === true;
  });
  listen(events.toggle, (detail) => {
    if (typeof detail === 'boolean') setEnabled(detail);
  });
  window.addEventListener('pagehide', () => setEnabled(false));
})();
