import { dispatch, events, listen } from '../common/messages';
import { isList, isRecord } from '../common/validation';

export function createNycAddressAutocomplete(
  input: HTMLInputElement,
  choose: (address: string) => void,
) {
  const list = document.createElement('ul');
  list.className = 'nyc-ride-suggestions';
  list.id = 'nyc-ride-suggestions';
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Address suggestions');
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', list.id);

  let timer: number | undefined;
  let requestId = 0;
  let options: HTMLLIElement[] = [];
  let active = -1;

  function clear() {
    window.clearTimeout(timer);
    requestId++;
    options = [];
    active = -1;
    list.replaceChildren();
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
  }

  function render(addresses: string[]) {
    options = addresses.map((address, index) => {
      const option = document.createElement('li');
      option.id = `${list.id}-${index}`;
      option.textContent = address;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      option.addEventListener('click', () => choose(address));
      return option;
    });
    list.replaceChildren(...options);
    list.hidden = !options.length;
    input.setAttribute('aria-expanded', String(!list.hidden));
  }

  function highlight(index: number) {
    const option = options[index];
    if (!option) return;
    options[active]?.setAttribute('aria-selected', 'false');
    active = index;
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({ block: 'nearest' });
  }

  input.addEventListener('input', () => {
    clear();
    const query = input.value.trim();
    if (query.length < 2) return;

    const id = requestId;
    timer = window.setTimeout(() => {
      dispatch(events.suggest, { id, query });
    }, 150);
  });

  input.addEventListener('keydown', (event) => {
    if (!options.length || event.isComposing) return;
    const { key } = event;
    if (key === 'ArrowDown' || key === 'ArrowUp') {
      event.preventDefault();
      const offset = key === 'ArrowDown' ? 1 : -1;
      const next =
        active < 0
          ? offset > 0
            ? 0
            : options.length - 1
          : (active + offset + options.length) % options.length;
      highlight(next);
    } else if (key === 'Enter' && active >= 0) {
      const address = options[active]?.textContent;
      if (!address) return;
      event.preventDefault();
      choose(address);
    } else if (key === 'Escape') {
      event.preventDefault();
      clear();
    }
  });

  listen(events.suggestions, (detail) => {
    if (!isRecord(detail) || detail.id !== requestId || !isList(detail.result))
      return;
    render(detail.result.filter((address) => typeof address === 'string'));
  });

  clear();
  return { list, clear };
}
