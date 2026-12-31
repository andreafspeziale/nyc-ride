import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { loadRuntime, onDetail } from '../../test/fixtures/runtime';

class Element extends EventTarget {
  children: Element[] = [];
  hidden = false;
  textContent = '';
  value = '';

  append(...children: Element[]) {
    this.children.push(...children);
  }

  prepend(...children: Element[]) {
    this.children.unshift(...children);
  }

  setAttribute() {}
  removeAttribute() {}

  replaceChildren(...children: Element[]) {
    this.children = children;
  }

  focus() {}
}

interface Navigation {
  actions: Element;
  segments: unknown[];
  status(): { instruction: string };
  suspend(): void;
}

interface NavigationRuntime {
  createNycNavigation(
    graph: object,
    readRider: () => object,
    formatDistance: (meters: number) => string,
  ): Navigation;
}

interface AddressRequest {
  id: number;
  query: string;
}

interface AddressReply {
  id: number;
  result:
    | { error: string }
    | { address: string; street: string; x: number; z: number };
}

async function navigationFixture() {
  const document = Object.assign(new EventTarget(), {
    createElement: () => new Element(),
  });
  let nextTimer = 0;
  const timers = new Map<number, () => void>();
  const window = {
    setTimeout(callback: () => void) {
      const id = ++nextTimer;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id: number | undefined) {
      if (id !== undefined) timers.delete(id);
    },
  };
  const { createNycNavigation } = await loadRuntime<NavigationRuntime>(
    'navigation/navigation',
    { document, CustomEvent, window },
    'cjs',
  );
  const navigation = createNycNavigation({}, () => ({}), String);
  const open = navigation.actions.children[0];
  const form = navigation.actions.children[1];
  assert.ok(open);
  assert.ok(form);
  const input = form.children[0];
  assert.ok(input);
  let request: AddressRequest | undefined;
  onDetail<AddressRequest>(document, 'nyc-ride:find-address', (detail) => {
    request = detail;
  });

  return {
    navigation,
    open,
    form,
    search(query: string) {
      open.dispatchEvent(new Event('click'));
      input.value = query;
      form.dispatchEvent(new Event('submit', { cancelable: true }));
      assert.equal(request?.query, query);
    },
    reply(result: AddressReply['result']) {
      assert.ok(request);
      document.dispatchEvent(
        new CustomEvent<AddressReply>('nyc-ride:address-result', {
          detail: { id: request.id, result },
        }),
      );
    },
    runTimers() {
      for (const [id, callback] of timers) {
        timers.delete(id);
        callback();
      }
    },
  };
}

test('a fast address lookup does not flash checking feedback or overwrite its result', async () => {
  const { navigation, search, reply, runTimers } = await navigationFixture();

  search('999999 Bedford Street');
  assert.equal(navigation.status().instruction, '');
  reply({ error: 'not-found' });
  runTimers();

  assert.equal(
    navigation.status().instruction,
    'Address not found, try a nearby one.',
  );
});

test('a slow lookup shows feedback but cannot start a route after switching off', async () => {
  const { navigation, open, form, search, reply, runTimers } =
    await navigationFixture();
  const address = '90 Bedford Street';

  search(address);
  runTimers();
  assert.equal(navigation.status().instruction, 'Checking address…');

  navigation.suspend();
  reply({ address, street: 'BEDFORD ST', x: -432, z: -994 });

  assert.equal(navigation.segments.length, 0);
  assert.equal(form.hidden, true);
  assert.equal(open.hidden, false);
  assert.equal(navigation.status().instruction, '');
});
