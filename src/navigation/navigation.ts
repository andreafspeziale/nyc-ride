import {
  angleBetween,
  type RiderPosition,
  toDegrees,
} from '../common/geometry';
import { dispatch, events, listen } from '../common/messages';
import { isFiniteNumber, isRecord } from '../common/validation';
import type { Address } from './address';
import { createNycAddressAutocomplete } from './autocomplete';
import { createNycGuidance, type Guidance } from './guidance';
import type { StreetGraph } from './roads';
import { segmentYaw } from './routing';

interface DestinationResult {
  ok: boolean;
  message: string;
}

export function createNycNavigation(
  graph: StreetGraph,
  readRider: () => RiderPosition,
  formatDistance: (meters: number) => string,
) {
  const guidance = createNycGuidance(graph);
  const node = document.createElement('div');
  node.className = 'nyc-ride-nav';
  const actions = document.createElement('div');
  actions.className = 'nyc-ride-nav-actions';
  const button = (text: string, type: 'button' | 'submit' = 'button') =>
    Object.assign(document.createElement('button'), {
      textContent: text,
      type,
    });
  const open = button('Go to address');
  const form = document.createElement('form');
  const input = Object.assign(document.createElement('input'), {
    type: 'text',
    placeholder: 'Street or address',
    maxLength: 120,
    autocomplete: 'off',
    required: true,
  });
  input.setAttribute('aria-label', 'Manhattan destination address');
  input.setAttribute('data-1p-ignore', '');
  const submit = button('Go', 'submit');
  const cancel = button('Cancel');
  const clear = button('Clear route');
  const instruction = document.createElement('strong');
  instruction.className = 'nyc-ride-instruction';
  instruction.setAttribute('role', 'status');
  const destination = document.createElement('p');
  destination.className = 'nyc-ride-destination';
  const autocomplete = createNycAddressAutocomplete(input, (address) => {
    input.value = address;
    form.requestSubmit();
  });
  form.hidden = clear.hidden = true;
  form.append(input, submit, cancel, autocomplete.list);
  actions.append(open, form, clear);
  node.append(instruction, destination, actions);

  let searchId = 0;
  let searching = false;
  let lookupFeedback: number | undefined;
  let pending: ((result: DestinationResult) => void) | undefined;
  let currentGuidance: Guidance | undefined;
  let controlsMotion: Animation | undefined;

  function say(text: string) {
    if (instruction.textContent !== text) instruction.textContent = text;
  }

  function showControls(mode: 'prompt' | 'search' | 'route', animate = false) {
    const previousWidth = animate ? actions.offsetWidth : 0;
    controlsMotion?.cancel();
    controlsMotion = undefined;

    const showSearch = mode === 'search';
    if (showSearch === form.hidden) {
      form.hidden = !showSearch;
      if (showSearch) actions.append(instruction);
      else node.prepend(instruction);
    }
    open.hidden = mode !== 'prompt';
    clear.hidden = mode !== 'route';

    if (
      !previousWidth ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    )
      return;
    const width = actions.offsetWidth;
    if (!width || previousWidth === width) return;

    controlsMotion = actions.animate(
      [{ width: `${previousWidth}px` }, { width: `${width}px` }],
      { duration: 185, easing: 'cubic-bezier(.22, 1, .36, 1)' },
    );
  }

  function startSearch() {
    showControls('search', true);
    input.focus({ preventScroll: true });
  }

  function cancelLookup() {
    searchId++;
    finishLookup({ ok: false, message: 'Address lookup interrupted.' });
  }

  function finishLookup(result: DestinationResult) {
    window.clearTimeout(lookupFeedback);
    lookupFeedback = undefined;
    searching = submit.disabled = false;
    const lookup = pending;
    pending = undefined;
    lookup?.(result);
  }

  function reset(animate = false) {
    cancelLookup();
    autocomplete.clear();
    guidance.clear();
    currentGuidance = undefined;
    destination.textContent = '';
    say('');
    showControls('prompt', animate);
  }

  function describe(outcome: Guidance): string {
    if (outcome.kind === 'off-route')
      return 'No bike route from here. Get onto a connected street to continue.';
    if (outcome.kind === 'arrived') return 'You have arrived.';

    const { maneuver } = outcome;
    if (maneuver.type === 'right' || maneuver.type === 'left') {
      const turn = `${maneuver.type}${maneuver.street ? ` onto ${maneuver.street}` : ''}`;
      return maneuver.meters <= 12
        ? `Turn ${turn} now`
        : `In ${formatDistance(maneuver.meters)}, turn ${turn}`;
    }
    if (maneuver.type === 'turn-around') return 'Turn around';
    return 'Continue straight';
  }

  function render(outcome: Guidance, message = describe(outcome)) {
    currentGuidance = outcome;
    destination.textContent =
      outcome.kind === 'route'
        ? `${outcome.address} · ${formatDistance(outcome.meters)} remaining`
        : outcome.address;
    say(message);
  }

  function select(result: Address): DestinationResult {
    const outcome = guidance.select(result, readRider());
    if (outcome.kind === 'address-off-map')
      return lookupError(
        'Address found, but no rideable street is nearby in the game.',
      );
    if (outcome.kind === 'rider-off-map')
      return lookupError('Start from a mapped street, then try again.');
    if (outcome.kind === 'unreachable')
      return lookupError(
        'Address found, but no bike route follows the game’s traffic directions from here.',
      );

    showControls('route', true);
    const message = describe(outcome);
    render(outcome, message);
    return { ok: true, message };
  }

  open.addEventListener('click', startSearch);
  cancel.addEventListener('click', () => reset(true));
  clear.addEventListener('click', () => reset());
  node.addEventListener('keydown', (event) => event.stopPropagation());
  input.addEventListener('input', () => {
    if (searching) cancelLookup();
    say('');
  });
  function startLookup(query: string) {
    autocomplete.clear();
    submit.disabled = searching = true;
    say('');
    lookupFeedback = window.setTimeout(() => say('Checking address…'), 200);
    dispatch(events.find, { id: ++searchId, query });
  }

  function lookupError(message: string): DestinationResult {
    return { ok: false, message };
  }

  function showLookup(result: unknown): DestinationResult {
    if (!isRecord(result))
      return lookupError('The local address index could not be loaded.');
    if (result.error === 'format')
      return lookupError('Enter a house number and a Manhattan street.');
    if (result.error === 'not-found')
      return lookupError('Address not found, try a nearby one.');
    if (result.error === 'ambiguous')
      return lookupError(
        'More than one match. Try adding the ZIP code, e.g. New York, NY 10014.',
      );
    const { address, street, x, z } = result;
    if (
      typeof address !== 'string' ||
      typeof street !== 'string' ||
      !isFiniteNumber(x) ||
      !isFiniteNumber(z)
    ) {
      return lookupError('The local address index could not be loaded.');
    }
    return select({ address, street, x, z });
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    cancelLookup();
    startLookup(input.value);
  });
  listen(events.found, (detail) => {
    if (!searching || !isRecord(detail) || detail.id !== searchId) return;
    const result = showLookup(detail.result);
    if (!result.ok) say(result.message);
    finishLookup(result);
  });

  function hasArrived() {
    return currentGuidance?.kind === 'arrived';
  }

  return {
    node,
    actions,
    get arrived() {
      return hasArrived();
    },
    status() {
      return {
        guidance: currentGuidance ?? null,
        arrived: hasArrived(),
        instruction: instruction.textContent ?? '',
      };
    },
    headingErrorDegrees(yaw: number) {
      const first = guidance.segments[0];
      const heading = first && segmentYaw(graph, first, 'start', 4);
      return heading === undefined
        ? null
        : Math.round(toDegrees(angleBetween(yaw, heading)));
    },
    ownsInput(target: EventTarget | null) {
      return target instanceof Node && node.contains(target);
    },
    setDestination(
      query: string,
      signal?: AbortSignal,
    ): Promise<DestinationResult> {
      if (signal?.aborted)
        return Promise.resolve({
          ok: false,
          message: 'Address lookup interrupted.',
        });
      reset();
      showControls('search');
      input.value = query;
      return new Promise((resolve) => {
        const abort = () => {
          cancelLookup();
          say('Address lookup interrupted.');
        };
        const timeout = window.setTimeout(() => {
          say('Address lookup timed out.');
          finishLookup({ ok: false, message: 'Address lookup timed out.' });
        }, 3000);
        pending = (result) => {
          window.clearTimeout(timeout);
          signal?.removeEventListener('abort', abort);
          resolve(result);
        };
        signal?.addEventListener('abort', abort, { once: true });
        startLookup(query);
      });
    },
    get segments() {
      return guidance.segments;
    },
    get revision() {
      return guidance.revision;
    },
    update(now: number, immediate = false) {
      const outcome = guidance.update(readRider(), now, immediate);
      if (outcome) render(outcome);
    },
    suspend() {
      if (searching) reset();
      else autocomplete.clear();
    },
  };
}
