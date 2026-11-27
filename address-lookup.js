function createAddressLookup(input, selectAddress) {
  const list = document.getElementById('address-options');
  const status = document.getElementById('address-lookup-status');
  const retry = document.getElementById('address-lookup-retry');
  const cache = new Map();
  const typingPause = 250;
  const requestSpacing = 650;
  let lastRequestAt = -Infinity;
  let timer;
  let request;
  let options = [];
  let highlighted = -1;

  function setStatus(message) {
    status.hidden = !message;
    status.textContent = message;
  }

  function clear() {
    clearTimeout(timer);
    timer = undefined;
    request?.abort();
    request = undefined;
    options = [];
    highlighted = -1;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    list.hidden = true;
    list.replaceChildren();
    retry.hidden = true;
    setStatus('');
  }

  function render(results, wantsHouse) {
    const previous = options[highlighted]?.label;
    const sameLabels = results.length === options.length && results.every((option, i) => option.label === options[i].label);
    options = results;
    if (!sameLabels) list.replaceChildren(...results.map(({label, district}, index) => {
      const option = document.createElement('li');
      option.id = 'address-option-' + index;
      option.dataset.index = index;
      option.setAttribute('role', 'option');
      option.setAttribute('aria-selected', 'false');
      const name = document.createElement('strong');
      name.textContent = label;
      option.append(name);
      if (district) {
        const hint = document.createElement('small');
        hint.textContent = district;
        option.append(hint);
      }
      return option;
    }));
    highlighted = options.findIndex(option => option.label === previous);
    if (highlighted < 0) input.removeAttribute('aria-activedescendant');
    else {
      const option = list.children[highlighted];
      option.setAttribute('aria-selected', 'true');
      input.setAttribute('aria-activedescendant', option.id);
    }
    list.hidden = !results.length;
    input.setAttribute('aria-expanded', String(Boolean(results.length)));
    if (!results.length) {
      setStatus(wantsHouse ? 'Не нашли такой дом. Уточните улицу или номер.' : 'Не нашли улицу. Уточните название.');
    } else {
      setStatus(wantsHouse ? 'Выберите дом из списка.' : 'Выберите улицу из списка.');
    }
  }

  function reuseMatches(query, street, number) {
    const matches = new Map();
    for (const results of Array.from(cache.values()).reverse()) {
      for (const option of results) {
        if (Boolean(option.point) !== query.wantsHouse || matches.has(option.label)) continue;
        const candidate = splitAddressQuery(option.label);
        const candidateStreet = addressStreet(candidate.street);
        const sameStreet = query.wantsHouse ? candidateStreet === street :
          candidateStreet.startsWith(street.replace(/[ьъ]$/, ''));
        if (!sameStreet || (query.wantsHouse && !houseNumberKey(candidate.number).startsWith(number))) continue;
        matches.set(option.label, option);
        if (matches.size === 8) return Array.from(matches.values());
      }
    }
    return Array.from(matches.values());
  }

  function update() {
    clear();
    const query = splitAddressQuery(input.value);
    const street = addressStreet(query.street);
    if (street.length < 2) return;
    if (query.wantsHouse && !/\d/.test(query.number)) {
      setStatus('Начните вводить номер дома.');
      return;
    }
    const number = houseNumberKey(query.number);
    const key = JSON.stringify([query.wantsHouse, street, number]);
    const cached = cache.get(key);
    if (cached) {
      render(cached, query.wantsHouse);
      return;
    }
    const quickResults = reuseMatches(query, street, number);
    if (quickResults.length) render(quickResults, query.wantsHouse);
    setStatus(quickResults.length ? 'Уточняем подсказки…' : 'Ищем адрес…');
    const delay = Math.max(typingPause, requestSpacing - (performance.now() - lastRequestAt));
    timer = setTimeout(async () => {
      timer = undefined;
      lastRequestAt = performance.now();
      const controller = new AbortController();
      request = controller;
      const timeout = setTimeout(() => controller.abort(), 9000);
      try {
        const results = await findAddressSuggestions(query, controller.signal);
        if (request !== controller) return;
        if (results.length) {
          cache.set(key, results);
          if (cache.size > 24) cache.delete(cache.keys().next().value);
        }
        render(results.length ? results : quickResults, query.wantsHouse);
      } catch {
        if (request === controller) {
          setStatus(quickResults.length ? 'Показаны уже найденные варианты.' : 'Поиск адреса временно недоступен.');
          retry.hidden = false;
        }
      } finally {
        clearTimeout(timeout);
        if (request === controller) request = undefined;
      }
    }, delay);
  }

  function choose(index) {
    const option = options[index];
    if (!option) return;
    clear();
    selectAddress(option);
  }

  function highlight(index) {
    list.children[highlighted]?.setAttribute('aria-selected', 'false');
    highlighted = index;
    const option = list.children[index];
    option.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', option.id);
    option.scrollIntoView({block: 'nearest'});
  }

  input.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (options.length || request || timer)) {
      event.preventDefault();
      clear();
    }
    if (!options.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = event.key === 'ArrowDown' ? Math.min(options.length - 1, highlighted + 1) :
        highlighted < 0 ? options.length - 1 : Math.max(0, highlighted - 1);
      highlight(next);
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      if (highlighted >= 0) choose(highlighted);
      else if (options.length === 1) choose(0);
    }
  });
  list.addEventListener('mousedown', event => event.preventDefault());
  list.addEventListener('click', event => {
    const option = event.target.closest('[data-index]');
    if (option) choose(Number(option.dataset.index));
  });
  input.parentElement.addEventListener('focusout', event => {
    if (!input.parentElement.contains(event.relatedTarget) && retry.hidden) clear();
  });
  retry.addEventListener('click', () => {
    input.focus({preventScroll: true});
    update();
  });

  return {update, clear};
}
