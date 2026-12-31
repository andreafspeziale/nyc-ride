import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { loadRuntime, onDetail } from '../../test/fixtures/runtime';

class Element extends EventTarget {
  attributes = new Map<string, string>();
  children: Element[] = [];
  className = '';
  hidden = false;
  id = '';
  textContent: string | null = '';
  value = '';

  setAttribute(name: string, value: string) {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string) {
    this.attributes.delete(name);
  }

  replaceChildren(...children: Element[]) {
    this.children = children;
  }

  scrollIntoView() {}
}

interface AutocompleteRuntime {
  createNycAddressAutocomplete(
    input: Element,
    choose: (address: string) => void,
  ): { list: Element };
}

interface SuggestionsDetail {
  id: number;
  result: unknown;
}

test('shows the current query results and lets the rider choose one from the keyboard', async () => {
  const requests: { id: number; query: string }[] = [];
  const chosen: string[] = [];
  const input = new Element();
  const document = Object.assign(new EventTarget(), {
    createElement: () => new Element(),
  });
  onDetail<{ id: number; query: string }>(
    document,
    'nyc-ride:suggest-addresses',
    (detail) => requests.push(detail),
  );
  let pending: (() => void) | undefined;
  const window = {
    setTimeout: (callback: () => void) => {
      pending = callback;
      return 0;
    },
    clearTimeout: () => {
      pending = undefined;
    },
  };
  const { createNycAddressAutocomplete } =
    await loadRuntime<AutocompleteRuntime>(
      'navigation/autocomplete',
      { document, window, CustomEvent },
      'cjs',
    );
  const { list } = createNycAddressAutocomplete(input, (address) =>
    chosen.push(address),
  );
  const type = (value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
    assert.ok(pending);
    pending();
  };
  const reply = (id: number, result: string[]) =>
    document.dispatchEvent(
      new CustomEvent<SuggestionsDetail>('nyc-ride:address-suggestions', {
        detail: { id, result },
      }),
    );
  const key = (value: string) =>
    input.dispatchEvent(
      Object.assign(new Event('keydown', { cancelable: true }), { key: value }),
    );

  type('Bedf');
  type('90 Bed');
  const firstRequest = requests[0];
  assert.ok(firstRequest);
  reply(firstRequest.id, ['2 Bedford St']);

  assert.equal(list.hidden, true);

  const latestRequest = requests[1];
  assert.ok(latestRequest);
  reply(latestRequest.id, ['90 Bedford St']);
  key('ArrowDown');
  key('Enter');

  assert.equal(list.hidden, false);
  const firstOption = list.children[0];
  assert.ok(firstOption);
  assert.equal(input.attributes.get('aria-activedescendant'), firstOption.id);
  assert.deepEqual(chosen, ['90 Bedford St']);
});
