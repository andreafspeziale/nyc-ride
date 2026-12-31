import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, cp, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isList, isRecord } from '../src/common/validation';

type Packet = Record<string, unknown>;
type Send = (
  method: string,
  params?: Packet,
  sessionId?: string,
) => Promise<Packet>;
type Browser = Awaited<ReturnType<typeof connect>>;
type Tab = Awaited<ReturnType<Browser['tab']>>;

const origin = 'https://bikenyc.netlify.app';
const key = `nyc-ride:coverage:v2:${origin}:test-map`;
const hud = "document.querySelector('.nyc-ride-stats')?.textContent";
const openAddress =
  "document.querySelector('.nyc-ride-nav button:not(.nyc-ride-agent)')";
const suggestion = "document.querySelector('.nyc-ride-suggestions li')";
const testWebMcp = process.env.TEST_WEBMCP === '1';

// Chrome and page replies are untyped JSON; read them by path and check each value used.
function at(value: unknown, ...path: (string | number)[]): unknown {
  return path.reduce<unknown>(
    (node, step) =>
      isList(node) && typeof step === 'number'
        ? node[step]
        : isRecord(node)
          ? node[step]
          : undefined,
    value,
  );
}

function number(value: unknown): number {
  assert.ok(
    typeof value === 'number',
    `Expected a number, got ${String(value)}`,
  );
  return value;
}

function string(value: unknown): string {
  assert.ok(
    typeof value === 'string',
    `Expected a string, got ${String(value)}`,
  );
  return value;
}

async function until<T>(
  description: string,
  condition: () => T | Promise<T>,
): Promise<T> {
  const deadline = Date.now() + 10_000;
  do {
    const result = await condition();
    if (result) return result;
    await Bun.sleep(50);
  } while (Date.now() < deadline);
  throw new Error(`Timed out: ${description}`);
}

async function connect(
  url: string,
  onRequest: (packet: Packet, send: Send) => Promise<unknown>,
) {
  const socket = new WebSocket(url);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('CDP failed')), {
      once: true,
    });
  });
  let nextId = 0;
  const pending = new Map<number, (packet: Packet) => void>();
  const errors: string[] = [];
  const traces: unknown[] = [];
  socket.addEventListener('message', (event) => {
    const data: unknown = event.data;
    const packet: unknown = JSON.parse(string(data));
    if (!isRecord(packet)) return;
    if (packet.method === 'Fetch.requestPaused') {
      onRequest(packet, send).catch((error: unknown) =>
        errors.push(error instanceof Error ? error.message : String(error)),
      );
    } else if (packet.method === 'Runtime.exceptionThrown') {
      const details = at(packet, 'params', 'exceptionDetails');
      errors.push(
        String(at(details, 'exception', 'description') ?? at(details, 'text')),
      );
    } else if (
      packet.method === 'Runtime.consoleAPICalled' &&
      at(packet, 'params', 'args', 0, 'value') === 'NYC Ride trace'
    ) {
      const trace: unknown = JSON.parse(
        string(at(packet, 'params', 'args', 1, 'value')),
      );
      traces.push(trace);
    } else if (typeof packet.id === 'number') {
      pending.get(packet.id)?.(packet);
    }
  });

  const send: Send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`Chrome did not reply to ${method}`));
      }, 5_000);
      pending.set(id, (packet) => {
        clearTimeout(timer);
        pending.delete(id);
        if (packet.error)
          reject(new Error(String(at(packet, 'error', 'message'))));
        else if (isRecord(packet.result)) resolve(packet.result);
        else reject(new Error(`Chrome sent no result for ${method}`));
      });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });

  async function tab(url = 'about:blank') {
    const targetId = string(
      (await send('Target.createTarget', { url })).targetId,
    );
    const sessionId = string(
      (await send('Target.attachToTarget', { targetId, flatten: true }))
        .sessionId,
    );
    const call = (method: string, params?: Packet) =>
      send(method, params, sessionId);
    await call('Runtime.enable');
    return {
      call,
      activate: () => send('Target.activateTarget', { targetId }),
      async read(expression: string): Promise<unknown> {
        const result = await call('Runtime.evaluate', {
          expression,
          awaitPromise: true,
          returnByValue: true,
        });
        const details = result.exceptionDetails;
        if (details)
          throw new Error(
            String(
              at(details, 'exception', 'description') ?? at(details, 'text'),
            ),
          );
        return at(result, 'result', 'value');
      },
    };
  }
  return { tab, errors, traces, close: () => socket.close() };
}

async function verify(browser: Browser, extensionId: string) {
  const probe = await browser.tab(
    `chrome-extension://${extensionId}/probe.html`,
  );
  await until('extension test page to load', () =>
    probe.read('chrome.runtime?.id'),
  );
  const inActiveTab = (code: string) =>
    probe.read(
      `(async()=>{const [tab]=await chrome.tabs.query({active:true,currentWindow:true});return ${code}})()`,
    );
  const toggle = () =>
    inActiveTab(
      "chrome.tabs.sendMessage(tab.id,'nyc-ride:toggle',{frameId:0})",
    );
  const badge = () => inActiveTab('chrome.action.getBadgeText({tabId:tab.id})');
  const saved = () =>
    probe.read(
      `chrome.storage.local.get(${JSON.stringify(key)}).then(data=>data[${JSON.stringify(key)}])`,
    );
  const savedSpans = async () => {
    const spans = at(await saved(), 'coverage', 0);
    return isList(spans) ? spans.length : 0;
  };

  async function game(start: number) {
    const tab = await browser.tab();
    await tab.call('Fetch.enable', {
      patterns: [{ urlPattern: `${origin}/*` }],
    });
    await tab.activate();
    await tab.call('Page.navigate', { url: `${origin}/?start=${start}` });
    await until('fixture HUD', () =>
      tab.read('Boolean(window.moveFixtureBike)'),
    );
    assert.equal(await tab.read(hud), undefined);
    assert.equal(await badge(), '');
    return tab;
  }

  async function enable(tab: Tab, explored: number) {
    await toggle();
    await until(
      'the badge and restored exploration counter',
      async () =>
        (await badge()) === 'ON' &&
        (await tab.read(hud)) === `0 m ridden · ${explored} m explored`,
    );
    assert.equal(
      await tab.read(
        "Boolean(document.querySelector('#loading .nyc-ride-stats'))",
      ),
      false,
    );
  }

  async function ride(tab: Tab, explored: number) {
    for (let distance = 1; distance <= 6; distance++) {
      await tab.read('window.moveFixtureBike()');
      await until(
        `the counter to reach ${distance} m`,
        async () =>
          (await tab.read(hud)) ===
          `${distance} m ridden · ${explored + distance} m explored`,
      );
    }
  }

  const a = await game(20);
  const speedBounds =
    "document.querySelector('.pace').getBoundingClientRect().toJSON()";
  const nativeSpeed = await a.read(speedBounds);
  await enable(a, 20);
  assert.deepEqual(
    await a.read(speedBounds),
    nativeSpeed,
    'enabling NYC Ride leaves the native speed display in place',
  );
  await a.call('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }],
  });
  const motion = await a.read(`(async () => {
    const row = document.querySelector('.nyc-ride-nav-actions');
    const bounds = () => row.getBoundingClientRect();
    const settled = () => Promise.all(row.getAnimations().map(animation => animation.finished));
    const closed = bounds();
    ${openAddress}.click();
    const opening = bounds();
    await settled();
    const open = bounds();
    row.querySelector('form button[type="button"]').click();
    const closing = bounds();
    await settled();
    const again = bounds();
    ${openAddress}.click();
    await settled();
    return {
      anchored: [opening, open, closing, again].every(rect => rect.left === closed.left && rect.top === closed.top),
      opensRight: Math.abs(opening.right - closed.right) < 1 && open.right > opening.right,
      closesLeft: Math.abs(closing.right - open.right) < 1 && again.right < closing.right,
    };
  })()`);
  assert.deepEqual(motion, {
    anchored: true,
    opensRight: true,
    closesLeft: true,
  });
  await a.call('Input.insertText', { text: '90 Bed' });
  await until('the bundled address suggestion', () =>
    a.read(`${suggestion}?.textContent==='90 Bedford St'`),
  );
  const suggestionLayout = await a.read(`(() => {
    const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
    const [field, go, cancel] = [...document.querySelector('.nyc-ride-nav form').children]
      .map(control => control.getBoundingClientRect());
    const row = bounds('.nyc-ride-nav-actions');
    const list = bounds('.nyc-ride-suggestions');
    const subtitle = bounds('.fw-words');
    const map = bounds('#ui .dial');
    return {
      gaps: [go.left - field.right, cancel.left - go.right, list.top - row.bottom],
      fullWidth: list.left === row.left && list.right === cancel.right,
      topLeft: row.left === map.left && row.top === map.left,
      clearOfSubtitle: list.bottom <= subtitle.top || list.right <= subtitle.left,
    };
  })()`);
  assert.deepEqual(suggestionLayout, {
    gaps: [6, 6, 6],
    fullWidth: true,
    topLeft: true,
    clearOfSubtitle: true,
  });
  assert.deepEqual(
    await a.read(speedBounds),
    nativeSpeed,
    'opening the address form leaves the speed display in place',
  );
  assert.equal(
    await a.read(
      "getComputedStyle(document.querySelector('.nyc-ride-suggestions')).scrollbarWidth",
    ),
    'thin',
  );
  assert.ok(
    await a.read(`(() => {
    const item = ${suggestion};
    const rect = item.getBoundingClientRect();
    return document.elementFromPoint(rect.left + 8, rect.top + rect.height / 2) === item;
  })()`),
    'suggestions are clickable below the clipped form',
  );
  await a.read(`${suggestion}.click()`);
  await until('a route to appear on the minimap', () =>
    a.read(`(() => {
    const canvas=document.querySelector('.nyc-ride-route');
    return document.querySelector('.nyc-ride-destination')?.textContent.startsWith('90 Bedford St ·')
      && canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data.some((v,i)=>i%4===3&&v>0);
  })()`),
  );
  const cleared = await a.read(`(async () => {
    const row = document.querySelector('.nyc-ride-nav-actions');
    await Promise.all(row.getAnimations().map(animation => animation.finished));
    const before = row.getBoundingClientRect();
    [...row.children].find(control => control.textContent === 'Clear route').click();
    const after = row.getBoundingClientRect();
    return { text: ${openAddress}.textContent, staysLevel: before.top === after.top && before.left === after.left, animates: row.getAnimations().length > 0 };
  })()`);
  assert.deepEqual(cleared, {
    text: 'Go to address',
    staysLevel: true,
    animates: false,
  });
  assert.deepEqual(
    await a.read(speedBounds),
    nativeSpeed,
    'setting and clearing a route leaves the speed display in place',
  );
  await ride(a, 20);
  await toggle();
  await until(
    'the badge and counters to disappear',
    async () => (await badge()) === '' && (await a.read(hud)) === undefined,
  );
  await until(
    'tab A’s write to persist',
    async () => (await savedSpans()) === 2,
  );

  const legacyKey = JSON.stringify('nyc-ride:coverage:v1:test-map');
  assert.equal(
    await a.read(`localStorage.getItem(${legacyKey})`),
    '{"0":[[90,110]]}',
  );
  const lateLegacy = '{"0":[[90,110],[114,116]]}';
  await a.read(
    `localStorage.setItem(${legacyKey}, ${JSON.stringify(lateLegacy)})`,
  );

  const b = await game(45);
  await enable(b, 28);
  await ride(b, 28);
  await b.call('Page.reload');
  await until(
    'the fixture to reload with NYC Ride off',
    async () =>
      (await b.read('Boolean(window.moveFixtureBike)')) &&
      (await b.read(hud)) === undefined &&
      (await badge()) === '',
  );
  await until(
    'both tabs’ progress to persist',
    async () => (await savedSpans()) === 4,
  );

  assert.deepEqual(await saved(), {
    coverage: {
      0: [
        [20, 26],
        [45, 51],
        [90, 110],
        [114, 116],
      ],
    },
  });
  await enable(b, 34);
  assert.equal(await b.read(`localStorage.getItem(${legacyKey})`), lateLegacy);
  if (testWebMcp) {
    await verifyWebMcp(b, browser.traces, () =>
      browser.tab(`chrome-extension://${extensionId}/options.html`),
    );
  }
  assert.deepEqual(browser.errors, []);
}

async function verifyWebMcp(
  tab: Tab,
  traces: readonly unknown[],
  openOptions: () => Promise<Tab>,
) {
  const names = async () => {
    const tools = await tab.read(
      'document.modelContext.getTools().then(tools=>tools.map(tool=>tool.name))',
    );
    assert.ok(isList(tools));
    return [...tools];
  };
  const invoke = async (name: string, input: unknown) => {
    const result = await tab.read(`(async () => {
    const api = document.modelContext;
    const tool = (await api.getTools()).find(tool => tool.name === ${JSON.stringify(name)});
    const result = await api.executeTool(tool, ${JSON.stringify(input)});
    return typeof result === 'string' ? JSON.parse(result) : result;
  })()`);
    assert.ok(isRecord(result), `${name} returned an object`);
    return result;
  };
  const traced = (match: (trace: unknown) => boolean) => traces.some(match);
  const keyCount = async () =>
    number(await tab.read('window.fixtureKeyboard.length'));
  const selector = '.nyc-ride-agent';
  const pressed = () =>
    tab.read(
      `document.querySelector('${selector}').getAttribute('aria-pressed')`,
    );
  const positionByAddress = (control: string) =>
    tab.read(`(() => {
    const icon = document.querySelector('${selector}').getBoundingClientRect();
    const address = ${control}.getBoundingClientRect();
    return { gap: address.left - icon.right, topOffset: address.top - icon.top, bottomOffset: address.bottom - icon.bottom };
  })()`);
  const placement = await positionByAddress(openAddress);
  assert.deepEqual(
    placement,
    { gap: 6, topOffset: 0, bottomOffset: 0 },
    'the agent toggle and Go to address share both edges and the same control gap',
  );
  assert.equal(await pressed(), 'false');
  assert.deepEqual(await names(), []);
  await tab.read(`document.querySelector('${selector}').click()`);
  assert.deepEqual(await names(), [], 'scripted clicks cannot opt in');

  async function optIn() {
    const center = await tab.read(`(() => {
      const rect = document.querySelector('${selector}').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    const mouse = {
      x: number(at(center, 'x')),
      y: number(at(center, 'y')),
      button: 'left',
      clickCount: 1,
    };
    await tab.call('Input.dispatchMouseEvent', {
      ...mouse,
      type: 'mousePressed',
    });
    await tab.call('Input.dispatchMouseEvent', {
      ...mouse,
      type: 'mouseReleased',
    });
    await until('WebMCP tools to appear after a user click', async () =>
      (await names()).includes('ride_step'),
    );
    assert.deepEqual((await names()).sort(), [
      'ride_move',
      'ride_status',
      'ride_step',
      'ride_turn',
      'set_destination',
    ]);
    assert.equal(await pressed(), 'true');
  }

  async function press(
    key: string,
    code: string,
    windowsVirtualKeyCode: number,
    text?: string,
  ) {
    const params = { key, code, windowsVirtualKeyCode };
    await tab.call('Input.dispatchKeyEvent', {
      ...params,
      type: text ? 'keyDown' : 'rawKeyDown',
      ...(text ? { text } : {}),
    });
    await tab.call('Input.dispatchKeyEvent', { ...params, type: 'keyUp' });
  }

  await optIn();
  const idle = await invoke('ride_status', {});
  assert.equal(idle.canRide, true);
  assert.equal(idle.movementInProgress, false);
  assert.equal(idle.turnReadiness, 'ready');
  assert.deepEqual(traces, [], 'agent riding does not log by default');

  const options = await openOptions();
  const checkbox = "document.querySelector('#debug-logging')";
  const ready = () =>
    options.read(`Boolean(${checkbox} && !${checkbox}.disabled)`);
  async function setLogging(enabled: boolean) {
    await options.activate();
    await until('the extension options to load', ready);
    assert.equal(await options.read(`${checkbox}.checked`), !enabled);
    await options.read(`${checkbox}.click()`);
    await until('the logging setting to save', () =>
      options.read(
        "document.querySelector('[role=status]').textContent === 'Saved.'",
      ),
    );
    await tab.activate();
  }

  await setLogging(true);
  await options.call('Page.reload');
  await until('the checked setting to survive reload', () =>
    options.read(`Boolean(${checkbox}?.checked && !${checkbox}.disabled)`),
  );
  await until('logging to enable when returning to the game tab', async () => {
    await invoke('ride_status', {});
    return traced((trace) => at(trace, 'tool') === 'ride_status');
  });

  await press(' ', 'Space', 32);
  assert.deepEqual(
    await names(),
    [],
    'Space cannot re-enable agent riding on keyup',
  );
  await optIn();
  await tab.read(`window.fixtureManualKeys = [];
    window.addEventListener('keydown', key => {
      if (key.isTrusted) window.fixtureManualKeys.push(key.code);
    });`);
  await press('w', 'KeyW', 87);
  assert.deepEqual(
    await names(),
    [],
    'pedaling manually disables agent riding',
  );
  assert.deepEqual(
    await tab.read('window.fixtureManualKeys'),
    ['KeyW'],
    'the game receives the manual pedal key',
  );
  await optIn();
  await tab.read(`(async () => {
    ${openAddress}.click();
    await Promise.all(document.querySelector('.nyc-ride-nav-actions').getAnimations().map(animation => animation.finished));
  })()`);
  assert.deepEqual(
    await positionByAddress("document.querySelector('.nyc-ride-nav input')"),
    placement,
    'the toggle stays in line to the left of the expanded address field',
  );
  await press('w', 'KeyW', 87, 'w');
  assert.equal(
    await tab.read("document.querySelector('.nyc-ride-nav input').value"),
    'w',
  );
  assert.ok(
    (await names()).includes('ride_step'),
    'typing in the address field is not bike input',
  );

  const before = await invoke('ride_status', {});
  const assigned = await invoke('set_destination', {
    address: '90 Bedford Street',
  });
  assert.equal(assigned.ok, true);
  assert.equal(at(assigned, 'guidance', 'kind'), 'route');
  assert.deepEqual(assigned.position, before.position);
  assert.equal(assigned.street, 'Bedford Street');
  assert.equal(assigned.headingErrorDegrees, 0);
  assert.match(
    string(
      await tab.read(
        "document.querySelector('.nyc-ride-destination').textContent",
      ),
    ),
    /^90 Bedford Street ·/,
  );
  await tab.read(
    "Promise.all(document.querySelector('.nyc-ride-nav-actions').getAnimations().map(animation => animation.finished))",
  );
  const clearRoute =
    "[...document.querySelectorAll('.nyc-ride-nav button')].find(button => button.textContent === 'Clear route')";
  assert.deepEqual(
    await positionByAddress(clearRoute),
    placement,
    'the toggle stays in line to the left of Clear route',
  );
  assert.ok(
    await tab.read(`(() => {
    const icon = document.querySelector('${selector}').getBoundingClientRect();
    const stats = document.querySelector('.nyc-ride-stats').getBoundingClientRect();
    const instruction = document.querySelector('.nyc-ride-instruction').getBoundingClientRect();
    return instruction.left === stats.left && instruction.top > icon.bottom;
  })()`),
    'route guidance stays beside the minimap and below the controls',
  );
  const coasted = await tab.read(`(async () => {
    const api = document.modelContext;
    const tool = (await api.getTools()).find(tool => tool.name === 'ride_status');
    window.moveFixtureBike();
    const result = await api.executeTool(tool, {});
    return typeof result === 'string' ? JSON.parse(result) : result;
  })()`);
  assert.equal(
    at(coasted, 'guidance', 'meters'),
    number(at(assigned, 'guidance', 'meters')) - 1,
    'status refreshes guidance after coasting',
  );
  await tab.read(`window.fixtureKeyboard = [];
    for (const event of ['keydown', 'keyup']) window.addEventListener(event, key => {
      if (!key.isTrusted) window.fixtureKeyboard.push(event + ':' + key.code);
    });`);
  await invoke('ride_step', { keys: ['W', 'D'], durationMs: 100 });
  assert.deepEqual(await tab.read('window.fixtureKeyboard'), [
    'keydown:KeyW',
    'keydown:KeyD',
    'keyup:KeyW',
    'keyup:KeyD',
  ]);
  const turning = invoke('ride_turn', { degrees: -30 });
  await until('the left steering key to be held', () =>
    tab.read("window.fixtureKeyboard.at(-1) === 'keydown:KeyA'"),
  );
  const busy = await invoke('ride_status', {});
  assert.equal(busy.movementInProgress, true);
  assert.equal(busy.turnReadiness, 'busy');
  await assert.rejects(invoke('ride_move', { meters: 10 }));
  assert.equal(await tab.read('window.fixtureKeyboard.at(-1)'), 'keydown:KeyA');

  await tab.read('window.turnFixtureBike(-34)');
  const turned = await turning;
  assert.deepEqual(turned.turn, {
    requestedDegrees: -30,
    turnedDegrees: -34,
    ended: 'target',
  });
  assert.equal(turned.movementInProgress, false);
  assert.equal(turned.turnReadiness, 'ready');
  assert.equal(
    turned.headingErrorDegrees,
    34,
    'the route is to the right of the new heading',
  );
  assert.equal(await tab.read('window.fixtureKeyboard.at(-1)'), 'keyup:KeyA');
  await until('a local turn trace', () =>
    traced((trace) => at(trace, 'tool') === 'ride_turn'),
  );
  const trace = traces.find((trace) => at(trace, 'tool') === 'ride_turn');
  assert.deepEqual(at(trace, 'turn'), turned.turn);
  assert.equal(
    number(at(trace, 'after', 'yawDegrees')) -
      number(at(trace, 'before', 'yawDegrees')),
    -34,
  );
  assert.ok(
    number(at(trace, 'durationMs')) > 0 && number(at(trace, 'gapMs')) >= 0,
  );
  await until('a busy movement rejection trace', () =>
    traced(
      (trace) =>
        at(trace, 'tool') === 'ride_move' &&
        at(trace, 'outcome') === 'error' &&
        at(trace, 'before', 'movementInProgress') === true &&
        at(trace, 'before', 'turnReadiness') === 'busy',
    ),
  );
  assert.ok(
    !JSON.stringify(traces).includes('90 Bedford'),
    'traces do not include the destination address',
  );

  for (const [speed, reason] of [
    [0.99, 'too-slow'],
    [4.01, 'too-fast'],
  ] as const) {
    await tab.read(`window.__fw.ctx.rider.speed = ${speed}`);
    const keysBefore = await keyCount();
    await assert.rejects(invoke('ride_turn', { degrees: 15 }));
    const state = await invoke('ride_status', {});
    assert.equal(
      state.canRide,
      true,
      'canRide still describes whether the game allows bicycle input',
    );
    assert.equal(state.turnReadiness, reason);
    assert.equal(await keyCount(), keysBefore);
    await until(`a ${reason} turn rejection trace`, () =>
      traced(
        (trace) =>
          at(trace, 'tool') === 'ride_turn' &&
          at(trace, 'outcome') === 'error' &&
          at(trace, 'before', 'turnReadiness') === reason &&
          at(trace, 'before', 'movementInProgress') === false,
      ),
    );
  }
  await tab.read('window.__fw.ctx.rider.speed = 2');
  await assert.rejects(invoke('ride_turn', { degrees: 15.5 }));
  assert.equal(
    (await invoke('ride_status', {})).turnReadiness,
    'ready',
    'readiness does not validate the requested angle',
  );

  await tab.read(`window.turnFixtureBike(34);
    window.fixtureMove = event => {
      if (event.isTrusted) return;
      const rider = window.__fw.ctx.rider;
      if (event.code === 'KeyW') { rider.at.x += 9; rider.speed = 6; }
      if (event.code === 'KeyS') { rider.at.x += 3; rider.speed = 0; }
    };
    window.addEventListener('keydown', window.fixtureMove);`);
  const moved = await invoke('ride_move', { meters: 12 });
  await tab.read("window.removeEventListener('keydown', window.fixtureMove)");
  assert.deepEqual(moved.move, {
    requestedMeters: 12,
    movedMeters: 12,
    ended: 'target',
  });
  assert.equal(moved.speedMps, 0);
  await until('a local move trace', () =>
    traced(
      (trace) =>
        at(trace, 'tool') === 'ride_move' &&
        at(trace, 'move', 'ended') === 'target',
    ),
  );

  await tab.read('window.__fw.ctx.rider.at.x = -432');
  const lastKey = await keyCount();
  const arrived = await invoke('ride_step', { keys: ['W'], durationMs: 100 });
  assert.equal(at(arrived, 'guidance', 'kind'), 'arrived');
  assert.equal(arrived.arrived, true);
  assert.equal(arrived.turnReadiness, 'arrived');
  assert.equal(arrived.speedMps, 0);
  assert.equal(
    await keyCount(),
    lastKey,
    'a queued pedal command cannot leave the destination',
  );

  const parked = await invoke('ride_move', { meters: 40 });
  assert.deepEqual(parked.move, {
    requestedMeters: 40,
    movedMeters: 0,
    ended: 'arrived',
  });
  await assert.rejects(invoke('ride_move', { meters: 81 }));
  await assert.rejects(invoke('ride_move', { meters: 40, finish: 'invalid' }));
  assert.equal(
    await keyCount(),
    lastKey,
    'no keys are sent while stopped at arrival',
  );

  await tab.read(`window.__fw.ctx.rider.speed = 2;
    window.addEventListener('keydown', event => {
      if (event.code === 'KeyS') window.__fw.ctx.rider.speed = 0;
    }, { once: true });`);
  const braked = await invoke('ride_move', { meters: 40, finish: 'cruise' });
  assert.deepEqual(braked.move, parked.move);
  assert.equal(braked.arrived, true);
  assert.equal(braked.speedMps, 0);
  assert.deepEqual(
    await tab.read(`window.fixtureKeyboard.slice(${lastKey})`),
    ['keydown:KeyS', 'keyup:KeyS'],
    'a rolling bike at arrival brakes once and never pedals',
  );

  const unknown = await invoke('set_destination', {
    address: '999999 Bedford Street',
  });
  assert.equal(unknown.ok, false);
  const notFound = 'Address not found, try a nearby one.';
  assert.equal(unknown.message, notFound);
  assert.equal(
    await tab.read(
      "document.querySelector('.nyc-ride-nav-actions .nyc-ride-instruction').textContent",
    ),
    notFound,
  );
  assert.equal(
    unknown.guidance,
    null,
    'a failed replacement must not report the old route',
  );
  assert.equal(
    await tab.read(
      "document.querySelector('.nyc-ride-destination').textContent",
    ),
    '',
  );
  const pendingMove = assert.rejects(invoke('ride_move', { meters: 80 }));
  await until('the pedal key to be held', () =>
    tab.read("window.fixtureKeyboard.at(-1) === 'keydown:KeyW'"),
  );
  const escape = { key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 };
  await tab.call('Input.dispatchKeyEvent', { ...escape, type: 'rawKeyDown' });
  await tab.call('Input.dispatchKeyEvent', { ...escape, type: 'keyUp' });
  await pendingMove;
  assert.equal(await tab.read('window.fixtureKeyboard.at(-1)'), 'keyup:KeyW');
  await until(
    'manual override to remove the tools',
    async () => (await names()).length === 0,
  );
  assert.equal(await pressed(), 'false');

  await optIn();
  await setLogging(false);
  await until('logging to stop without disabling agent riding', async () => {
    const count = traces.length;
    const state = await invoke('ride_status', {});
    assert.equal(state.canRide, true);
    assert.equal(
      state.movementInProgress,
      false,
      'takeover cleared the interrupted movement',
    );
    return traces.length === count;
  });

  await tab.read('window.__fw.ctx.rider.at.x = -405');
  const againstTraffic = await invoke('set_destination', {
    address: '90 Bedford Street',
  });
  assert.equal(againstTraffic.ok, false);
  assert.equal(againstTraffic.guidance, null);
  assert.match(
    string(againstTraffic.message),
    /no bike route follows the game’s traffic directions/i,
  );
  assert.equal(
    await tab.read(
      "document.querySelector('.nyc-ride-instruction').textContent",
    ),
    againstTraffic.message,
  );

  await tab.read('window.__fw.ctx.rider.at.x = -429');
  const justPast = await invoke('set_destination', {
    address: '90 Bedford Street',
  });
  assert.equal(justPast.ok, true);
  assert.equal(at(justPast, 'guidance', 'kind'), 'arrived');
  console.log(
    'Chrome WebMCP smoke passed: spacing, opt-in, address and one-way guidance, measured steering and motion, arrival braking, debug logging options, and manual takeover.',
  );
}

const chrome = process.env.CHROME_BIN;
if (!chrome)
  throw new Error(
    'Set CHROME_BIN to the Chrome for Testing or Chromium executable.',
  );
await access(chrome);
const root = join(import.meta.dir, '..');
const fixture = await readFile(
  join(import.meta.dir, 'fixtures/chrome-game.html'),
);
const temp = await realpath(await mkdtemp(join(tmpdir(), 'nyc-ride-smoke-')));
let chromeProcess: ReturnType<typeof Bun.spawn> | undefined;
let browser: Browser | undefined;
try {
  const extension = join(temp, 'extension');
  const profile = join(temp, 'profile');
  const artifact = process.argv[2];
  if (artifact) {
    await new Bun.Archive(Bun.file(artifact), { format: 'zip' }).extract(
      extension,
    );
  } else {
    await cp(join(root, 'extension'), extension, { recursive: true });
  }
  await Bun.write(
    join(extension, 'probe.html'),
    '<!doctype html><title>NYC Ride smoke probe</title>',
  );
  // Chrome derives unpacked extension IDs from the absolute path.
  const extensionId = createHash('sha256')
    .update(extension)
    .digest('hex')
    .slice(0, 32)
    .replace(/./g, (hex) => String.fromCharCode(97 + parseInt(hex, 16)));
  chromeProcess = Bun.spawn(
    [
      chrome,
      '--headless',
      '--no-first-run',
      '--disable-background-networking',
      '--remote-debugging-port=0',
      // A temporary profile alone does not prevent Chromium from using the macOS login keychain.
      ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : []),
      ...(testWebMcp ? ['--enable-features=WebMCP'] : []),
      `--disable-extensions-except=${extension}`,
      `--load-extension=${extension}`,
      `--user-data-dir=${profile}`,
      'about:blank',
    ],
    { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
  );
  const port = await until(
    'Chrome debugging port',
    async () =>
      (
        await readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(
          () => '',
        )
      ).split('\n')[0],
  );
  const version: unknown = await (
    await fetch(`http://127.0.0.1:${port}/json/version`)
  ).json();
  browser = await connect(
    string(at(version, 'webSocketDebuggerUrl')),
    (packet, send) => {
      const document = at(packet, 'params', 'resourceType') === 'Document';
      const sessionId = at(packet, 'sessionId');
      return send(
        'Fetch.fulfillRequest',
        {
          requestId: string(at(packet, 'params', 'requestId')),
          responseCode: document ? 200 : 204,
          responseHeaders: [
            { name: 'Content-Type', value: 'text/html; charset=utf-8' },
          ],
          ...(document ? { body: fixture.toString('base64') } : {}),
        },
        typeof sessionId === 'string' ? sessionId : undefined,
      );
    },
  );
  await verify(browser, extensionId);
  console.log(
    'Chrome smoke passed: live HUD, offline address and route, legacy migration, two-tab progress and reload.',
  );
} finally {
  browser?.close();
  if (chromeProcess?.exitCode === null) {
    chromeProcess.kill();
    await Promise.race([chromeProcess.exited, Bun.sleep(1500)]);
  }
  await rm(temp, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 100,
  });
}
