const $ = id => document.getElementById(id);
const byProductId = new Map(products.map(product => [product.id, product]));
const legacyStorageKey = 'market-near-home-v1';
const storageKey = 'market-near-home-tab-v1';
const tabIdKey = storageKey + '-id';
const deliveryMinimum = 1500;
const pickupHold = 5 * 60 * 60 * 1000;
const currency = new Intl.NumberFormat('ru-RU', {style: 'currency', currency: 'RUB', maximumFractionDigits: 0});
const distanceFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 1});
const weightFormat = new Intl.NumberFormat('ru-RU', {maximumFractionDigits: 3});
const dateFormat = new Intl.DateTimeFormat('ru-RU', {day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow'});
const money = amount => currency.format(amount);
const ordinaryError = 'Произошла ошибка. Попробуйте снова.';
const methods = {delivery: 'Доставка на дом', pickup: 'Самовывоз'};
const panels = {cart: 'cart-panel', checkout: 'checkout', payment: 'payment-panel'};
const titles = {cart: 'Корзина', checkout: 'Оформление заказа', payment: 'Оплата заказа'};
const deliveryStages = [
  {after: 0, label: 'Заказ собирается'},
  {after: 15000, label: 'Заказ передаётся курьеру'},
  {after: 30000, label: 'Курьер забрал заказ и едет'},
  {after: 60000, label: 'Заказ доставлен'}
];
const dialog = $('shop-dialog');
const checkout = $('checkout');
const address = $('address');
const addressLookup = createAddressLookup(address, selectDeliveryAddress);
let state = {cart: {}, order: null, address: '', addressPoint: null};
let selectedCategory = 'all';
let step = 'cart';
let toastTimer;
let retryAction;
let deliveryEstimate;
let selectedAddress;
let routeController;
let routeTimer;
let paymentDraft;
let orderTimer;

function element(tag, className, content) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (content !== undefined) node.textContent = content;
  return node;
}

function save(nextState) {
  sessionStorage.setItem(storageKey, JSON.stringify(nextState));
  state = nextState;
}

function load() {
  try {
    const tabState = sessionStorage.getItem(storageKey);
    const legacyState = tabState === null ? localStorage.getItem(legacyStorageKey) : null;
    const saved = JSON.parse(tabState ?? legacyState);
    if (!saved) {
      save(state);
      return;
    }
    for (const [id, qty] of Object.entries(saved.cart ?? {})) {
      if (byProductId.has(id) && Number.isInteger(qty) && qty >= 1 && qty <= 99) state.cart[id] = qty;
    }
    if (Object.hasOwn(methods, saved.order?.method) && Number.isFinite(saved.order.placedAt) &&
        Number.isFinite(saved.order.total) && typeof saved.order.id === 'string') {
      state.order = saved.order;
    }
    if (typeof saved.address === 'string') {
      state.address = saved.address.slice(0, address.maxLength);
      address.value = state.address;
      if (state.address && validAddressPoint(saved.addressPoint)) {
        state.addressPoint = saved.addressPoint;
        selectedAddress = {label: state.address, point: state.addressPoint};
      }
    }
    if (legacyState !== null) {
      save(state);
      localStorage.removeItem(legacyStorageKey);
    }
  } catch {
    notify(ordinaryError);
  }
}

function claimTab(tabId) {
  return new Promise((resolve, reject) => {
    navigator.locks.request(storageKey + '-' + tabId, {ifAvailable: true}, lock => {
      resolve(Boolean(lock));
      // A live document keeps its tab ID so a duplicated tab can detect the copy.
      if (lock) return new Promise(release => window.addEventListener('pagehide', release, {once: true}));
    }).catch(reject);
  });
}

async function loadTab() {
  if (navigator.locks) {
    try {
      let tabId = sessionStorage.getItem(tabIdKey);
      const copied = tabId !== null && !await claimTab(tabId);
      if (copied) save(state);
      if (!tabId || copied) {
        tabId = crypto.randomUUID();
        await claimTab(tabId);
        sessionStorage.setItem(tabIdKey, tabId);
      }
      window.addEventListener('pageshow', event => {
        if (event.persisted) claimTab(tabId).catch(() => {});
      });
      await navigator.locks.request(legacyStorageKey + '-migration', load);
      return;
    } catch {
      // Session storage still separates tabs if the browser disallows Web Locks.
    }
  }
  load();
}

function notify(message, retry) {
  clearFeedback();
  retryAction = retry;
  if (dialog.open && retry) {
    $('dialog-error').hidden = false;
    $('dialog-error').querySelector('p').textContent = message;
    return;
  }
  $('toast-message').textContent = message;
  $('toast-retry').hidden = !retry;
  $('toast').hidden = false;
  if (!retry) toastTimer = setTimeout(() => { $('toast').hidden = true; }, 2300);
}

function clearFeedback() {
  clearTimeout(toastTimer);
  retryAction = undefined;
  $('toast').hidden = true;
  $('dialog-error').hidden = true;
  $('catalog-cart-status').textContent = '';
  $('cart-quantity-status').textContent = '';
}

function retryLast() {
  const action = retryAction;
  clearFeedback();
  action?.();
}

function cartEntries() {
  return Object.entries(state.cart).map(([id, quantity]) => ({product: byProductId.get(id), quantity}));
}

function total() {
  return cartEntries().reduce((sum, {product, quantity}) => sum + product.price * quantity, 0);
}

function totalWeight(unit, quantity) {
  const weight = unit.match(/^(\d+(?:[,.]\d+)?)\s*(кг|г)$/);
  if (!weight) return '';
  const unitGrams = Math.round(Number(weight[1].replace(',', '.')) * (weight[2] === 'кг' ? 1000 : 1));
  const grams = unitGrams * quantity;
  return grams >= 1000 ? weightFormat.format(grams / 1000) + ' кг' : weightFormat.format(grams) + ' г';
}

function orderQuantity(product, quantity) {
  return totalWeight(product.unit, quantity) || quantity + ' × ' + product.unit;
}

function showCartAddition(product, quantity) {
  const status = $(dialog.open ? 'cart-quantity-status' : 'catalog-cart-status');
  let amount = orderQuantity(product, quantity);
  if (product.unit === '1 шт.') amount = quantity + ' шт.';
  else if (product.category === 'bread') amount = quantity + ' шт. (' + amount + ')';
  status.textContent = 'Добавлено в корзину — ' + product.name + '. В корзине ' + amount;
  toastTimer = setTimeout(() => { status.textContent = ''; }, 4000);
}

function paintImage(node, product) {
  node.style.backgroundImage = 'url(assets/sheet-' + product.sheet + '.jpg)';
  node.style.backgroundPosition = (product.column * 25) + '% ' + (product.row * 100 / 3) + '%';
}

function actionButton(product, action, name, label) {
  const button = element('button', name, label);
  button.type = 'button';
  button.dataset.product = product.id;
  button.dataset.action = action;
  const verbs = {add: 'Добавить', increase: 'Увеличить количество', decrease: 'Уменьшить количество'};
  button.setAttribute('aria-label', verbs[action] + ' — ' + product.name + ', ' + product.unit);
  return button;
}

function drawQuantity(container, product, alwaysStepper = false) {
  const quantity = state.cart[product.id] ?? 0;
  const unit = container.closest('.product-body')?.querySelector('.unit');
  if (unit) {
    const weight = quantity > 1 ? totalWeight(product.unit, quantity) : '';
    unit.textContent = weight ? product.unit + ' за порцию · ' + weight + ' в корзине' : product.unit;
  }
  if (!quantity && !alwaysStepper) {
    container.replaceChildren(actionButton(product, 'add', 'add', 'В корзину +'));
    return;
  }
  const stepper = element('div', 'stepper');
  const minus = actionButton(product, 'decrease', '', '−');
  const plus = actionButton(product, 'increase', '', '+');
  plus.disabled = quantity >= 99;
  stepper.append(minus, element('span', '', quantity), plus);
  container.replaceChildren(stepper);
}

function productCard(product) {
  const card = element('article', 'product');
  const picture = element('div', 'product-image');
  picture.setAttribute('aria-hidden', 'true');
  paintImage(picture, product);
  const body = element('div', 'product-body');
  const buy = element('div', 'product-buy');
  const quantity = element('div', 'product-quantity');
  quantity.dataset.quantity = product.id;
  buy.append(element('strong', 'price', money(product.price)), quantity);
  body.append(element('h3', '', product.name), element('p', 'unit', product.unit), buy);
  drawQuantity(quantity, product);
  card.append(picture, body);
  return card;
}

function drawCategories() {
  const list = [{id: 'all', name: 'Все продукты'}, ...categories];
  $('categories').replaceChildren(...list.map(category => {
    const button = element('button', '', (category.icon ? category.icon + ' ' : '') + category.name);
    button.type = 'button';
    button.dataset.category = category.id;
    return button;
  }));
}

function drawCatalog() {
  const query = normalizeStreet($('search').value);
  const results = products.filter(product => (selectedCategory === 'all' || selectedCategory === product.category) &&
    normalizeStreet(product.name).includes(query));
  $('showcase').hidden = Boolean(query) || selectedCategory !== 'all';
  $('catalog-title').textContent = selectedCategory === 'all' ? 'Все продукты' :
    categories.find(category => category.id === selectedCategory).name;
  $('catalog-count').textContent = 'Товаров: ' + results.length;
  $('no-products').hidden = Boolean(results.length);
  $('products').replaceChildren(...results.map(productCard));
  for (const button of $('categories').children) {
    button.setAttribute('aria-pressed', String(button.dataset.category === selectedCategory));
  }
}

function drawBadge() {
  $('cart-count').textContent = cartEntries().reduce((sum, item) => sum + item.quantity, 0);
}

function drawCart() {
  const entries = cartEntries();
  $('empty-cart').hidden = Boolean(entries.length);
  $('filled-cart').hidden = !entries.length;
  const lines = entries.map(({product, quantity}) => {
    const line = element('li', 'cart-line');
    const picture = element('div', 'cart-photo');
    picture.setAttribute('aria-hidden', 'true');
    paintImage(picture, product);
    const label = element('div', 'cart-label');
    label.append(element('strong', '', product.name), element('small', '', orderQuantity(product, quantity) + ' · ' + money(product.price) + ' за порцию'));
    const controls = element('div', 'cart-controls');
    const buttons = element('div');
    drawQuantity(buttons, product, true);
    controls.append(buttons, element('strong', '', money(product.price * quantity)));
    line.append(picture, label, controls);
    return line;
  });
  $('cart-lines').replaceChildren(...lines);
  $('cart-total').textContent = money(total());
}

function changeQuantity(product, quantity, action, origin) {
  const quantityBox = origin?.closest('[data-quantity]');
  const restoreCartFocus = Boolean(origin?.closest('#cart-lines'));
  try {
    const cart = {...state.cart};
    if (quantity > 0) cart[product.id] = quantity;
    else delete cart[product.id];
    save({...state, cart});
  } catch {
    const message = action === 'decrease' ? ordinaryError : 'Не удалось добавить товар в корзину. Попробуйте снова.';
    notify(message, () => changeQuantity(product, quantity, action, origin));
    return;
  }
  clearFeedback();
  drawBadge();
  for (const box of document.querySelectorAll('[data-quantity="' + product.id + '"]')) drawQuantity(box, product);
  if (dialog.open && step === 'cart') drawCart();
  const focusArea = restoreCartFocus ? $('cart-lines') : quantityBox;
  const nextAction = action === 'add' ? 'increase' : action;
  const newButton = focusArea?.querySelector('[data-product="' + product.id + '"][data-action="' + nextAction + '"]:not(:disabled)') ??
    focusArea?.querySelector('button:not(:disabled)');
  if (newButton) newButton.focus({preventScroll: true});
  else if (restoreCartFocus) (cartEntries().length ? $('checkout-button') : $('back-to-products')).focus();
  if (action === 'add' || action === 'increase') showCartAddition(product, quantity);
}

function showStep(next) {
  step = next;
  if (next !== 'checkout') {
    addressLookup.clear();
    if (routeTimer || routeController) resetRoute();
  }
  clearFeedback();
  $('dialog-title').textContent = titles[next];
  for (const [name, id] of Object.entries(panels)) $(id).hidden = next !== name;
  if (next === 'cart') drawCart();
  if (next === 'checkout') drawCheckout();
  if (!dialog.open) dialog.showModal();
  if (next === 'checkout') {
    resizeDeliveryMap();
    queueDeliveryRoute();
  }
  $('dialog-title').focus();
  dialog.scrollTop = 0;
}

function mode() { return checkout.elements.method.value; }

function drawCheckout() {
  const delivery = mode() === 'delivery';
  const shortfall = deliveryMinimum - total();
  const hasRoute = deliveryEstimate?.destination === address.value.trim();
  $('delivery-fields').hidden = !delivery;
  $('pickup-fields').hidden = delivery;
  address.disabled = !delivery;
  $('minimum-message').hidden = !delivery || shortfall <= 0;
  $('minimum-message').textContent = 'Для доставки добавьте товары ещё на ' + money(Math.max(0, shortfall)) + '.';
  $('checkout-total').textContent = money(total());
  $('payment-button').disabled = !cartEntries().length || (delivery && (shortfall > 0 || !hasRoute));
  if (delivery) resizeDeliveryMap();
}

function resetRoute() {
  clearTimeout(routeTimer);
  routeTimer = undefined;
  routeController?.abort();
  routeController = undefined;
  deliveryEstimate = undefined;
  $('route-retry').hidden = true;
  $('route-status').textContent = '';
  clearDeliveryRoute();
  drawCheckout();
}

function saveDraftAddress() {
  try {
    save({...state, address: address.value, addressPoint: selectedAddress?.point ?? null});
  } catch {
    notify(ordinaryError, saveDraftAddress);
  }
}

function selectDeliveryAddress(option) {
  resetRoute();
  selectedAddress = option.point ? option : undefined;
  address.value = option.label + (selectedAddress ? '' : ', ');
  address.setCustomValidity('');
  saveDraftAddress();
  address.focus({preventScroll: true});
  address.setSelectionRange(address.value.length, address.value.length);
  if (selectedAddress) queueDeliveryRoute();
  else addressLookup.update();
}

function queueDeliveryRoute() {
  const destination = selectedAddress?.label;
  if (step !== 'checkout' || !dialog.open || mode() !== 'delivery' || routeTimer ||
      routeController || !destination || address.value.trim() !== destination ||
      deliveryEstimate?.destination === destination) return;
  $('route-status').textContent = 'Готовим расчёт доставки…';
  routeTimer = setTimeout(() => {
    routeTimer = undefined;
    calculateRoute();
  }, 1000);
}

async function calculateRoute() {
  const selection = selectedAddress;
  if (step !== 'checkout' || !dialog.open || mode() !== 'delivery' || selection?.label !== address.value.trim()) return;
  const destination = selection.label;
  resetRoute();
  const controller = new AbortController();
  routeController = controller;
  $('route-status').textContent = 'Рассчитываем маршрут…';
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const estimate = await estimateDelivery(selection.point, controller.signal);
    if (routeController !== controller) return;
    deliveryEstimate = {...estimate, destination};
    const headline = element('strong', '', 'Примерно ' + estimate.totalMinutes + ' мин до доставки');
    const details = element('p', 'field-note', packingMinutes + ' мин на сборку и ' + estimate.driveMinutes +
      ' мин в пути (' + distanceFormat.format(estimate.distanceKm) + ' км). Оценка без учёта пробок.');
    $('route-status').replaceChildren(headline, details);
    showDeliveryRoute(estimate, destination);
    drawCheckout();
  } catch {
    if (routeController === controller) {
      $('route-status').textContent = 'Произошла ошибка при расчёте маршрута. Попробуйте снова.';
      $('route-retry').hidden = false;
    }
  } finally {
    clearTimeout(timeout);
    if (routeController === controller) routeController = undefined;
  }
}

function beginPayment(event) {
  event.preventDefault();
  const delivery = mode() === 'delivery';
  const estimate = deliveryEstimate?.destination === address.value.trim() ? deliveryEstimate.totalMinutes : null;
  if (!cartEntries().length || (delivery && (total() < deliveryMinimum || estimate === null))) {
    drawCheckout();
    return;
  }
  const fields = checkout.elements;
  if (!fields.firstName.value.trim() || !fields.lastName.value.trim() ||
      (delivery && !address.value.trim())) {
    notify('Заполните имя, фамилию и адрес, если нужна доставка.', () => checkout.reportValidity());
    return;
  }
  paymentDraft = {
    method: mode(), total: total(), estimate: delivery ? estimate : null,
    destination: delivery ? address.value.trim() : null
  };
  $('payment-summary').textContent = methods[paymentDraft.method] + ' · ' + money(paymentDraft.total);
  $('pay-button').textContent = 'Оплатить ' + money(paymentDraft.total);
  showStep('payment');
}

function pay() {
  if (!paymentDraft || step !== 'payment') return;
  const placedAt = Date.now();
  const items = cartEntries().map(({product, quantity}) => ({productId: product.id, quantity}));
  const order = {...paymentDraft, id: placedAt.toString(36).toUpperCase(), placedAt, items};
  try {
    save({cart: {}, order, address: '', addressPoint: null});
  } catch {
    notify(ordinaryError, pay);
    return;
  }
  paymentDraft = undefined;
  checkout.reset();
  selectedAddress = undefined;
  addressLookup.clear();
  resetRoute();
  drawBadge();
  drawCatalog();
  $('featured').replaceChildren(...featured.map(id => productCard(byProductId.get(id))));
  dialog.close();
  resetOrderPosition();
  setOrderExpanded(false);
  drawOrderCard();
  $('order-title').focus({preventScroll: true});
}

function setOrderExpanded(expanded) {
  $('order-card').classList.toggle('is-expanded', expanded);
  $('order-toggle').setAttribute('aria-expanded', String(expanded));
  $('order-toggle').textContent = expanded ? 'Свернуть' : 'Детали';
  $('order-details').hidden = !expanded;
}

function drawOrderCard() {
  const order = state.order;
  $('order-card').hidden = !order;
  if (!order) return;
  $('order-title').textContent = 'Заказ № ' + order.id;
  $('order-reference').textContent = methods[order.method] + ' · ' + money(order.total) +
    (order.destination ? ' · ' + order.destination : '');
  const list = $('order-items');
  const items = Array.isArray(order.items) ? order.items : [];
  list.replaceChildren(...items.flatMap(item => {
    const product = byProductId.get(item?.productId);
    if (!product || !Number.isInteger(item.quantity) || item.quantity < 1) return [];
    const line = element('li');
    line.append(element('span', '', product.name), element('span', '', orderQuantity(product, item.quantity)));
    return [line];
  }));
  list.hidden = !list.childElementCount;
  $('order-progress').hidden = order.method !== 'delivery';
  updateOrderStatus();
}

function updateOrderStatus() {
  clearTimeout(orderTimer);
  const order = state.order;
  if (!order) return;
  const elapsed = Math.max(0, Date.now() - order.placedAt);
  const status = $('order-status');
  const note = $('order-note');
  if (order.method === 'pickup') {
    const remaining = pickupHold - elapsed;
    status.textContent = remaining > 0 ? 'Заказ ждёт самовывоза' : 'Срок самовывоза истёк';
    note.textContent = pickupAddress;
    if (remaining > 0) {
      const minutes = Math.ceil(remaining / 60000);
      note.textContent += ' · Заберите до ' + dateFormat.format(order.placedAt + pickupHold) + ' по Москве. Осталось ' +
        Math.floor(minutes / 60) + ' ч ' + (minutes % 60) + ' мин.';
      orderTimer = setTimeout(updateOrderStatus, Math.min(remaining, remaining % 60000 || 60000));
    }
    return;
  }
  const stageIndex = deliveryStages.findLastIndex(stage => elapsed >= stage.after);
  const stage = deliveryStages[stageIndex];
  status.textContent = stage.label;
  $('order-progress').replaceChildren(...deliveryStages.map(({label}, index) => {
    const line = element('li', index < stageIndex ? 'passed' : '', label);
    if (index === stageIndex) line.setAttribute('aria-current', 'step');
    return line;
  }));
  note.textContent = order.estimate ?
    'Оценка со сборкой — ' + order.estimate + ' мин. Учебные статусы ускорены.' : 'Учебные статусы ускорены.';
  const next = deliveryStages[stageIndex + 1];
  if (next) orderTimer = setTimeout(updateOrderStatus, next.after - elapsed);
}

$('toast-retry').addEventListener('click', retryLast);
$('dialog-retry').addEventListener('click', retryLast);
$('categories').addEventListener('click', event => {
  const button = event.target.closest('[data-category]');
  if (!button) return;
  selectedCategory = button.dataset.category;
  drawCatalog();
  $('catalog').scrollIntoView({block: 'start'});
});
$('search').addEventListener('input', () => {
  selectedCategory = 'all';
  drawCatalog();
  if ($('search').value.trim()) $('catalog').scrollIntoView({block: 'start'});
});
document.addEventListener('click', event => {
  const button = event.target.closest('[data-product][data-action]');
  if (!button) return;
  const product = byProductId.get(button.dataset.product);
  const action = button.dataset.action;
  const quantity = (state.cart[product.id] ?? 0) + (action === 'decrease' ? -1 : 1);
  if (quantity >= 0 && quantity <= 99) changeQuantity(product, quantity, action, button);
});
$('cart-button').addEventListener('click', () => showStep('cart'));
$('order-toggle').addEventListener('click', () => setOrderExpanded($('order-details').hidden));
document.addEventListener('visibilitychange', () => { if (!document.hidden) updateOrderStatus(); });
for (const id of ['close-dialog', 'back-to-products']) $(id).addEventListener('click', () => dialog.close());
dialog.addEventListener('close', () => {
  addressLookup.clear();
  if (routeTimer || routeController) resetRoute();
  paymentDraft = undefined;
  clearFeedback();
});
$('checkout-button').addEventListener('click', () => showStep('checkout'));
$('back-to-cart').addEventListener('click', () => showStep('cart'));
$('back-to-checkout').addEventListener('click', () => showStep('checkout'));
checkout.addEventListener('change', event => {
  if (event.target.name === 'method') {
    if (mode() === 'pickup') {
      addressLookup.clear();
      if (routeTimer || routeController) resetRoute();
    }
    drawCheckout();
    queueDeliveryRoute();
  }
});
address.addEventListener('input', () => {
  selectedAddress = undefined;
  resetRoute();
  address.setCustomValidity(address.value && !address.value.trim() ? 'Укажите улицу и номер дома.' : '');
  saveDraftAddress();
  addressLookup.update();
});
address.addEventListener('focus', () => {
  if (!selectedAddress) addressLookup.update();
});
for (const field of [checkout.elements.firstName, checkout.elements.lastName]) {
  field.addEventListener('input', () => field.setCustomValidity(field.value && !field.value.trim() ? 'Заполните это поле.' : ''));
}
$('route-retry').addEventListener('click', () => {
  address.focus({preventScroll: true});
  calculateRoute();
});
checkout.addEventListener('submit', beginPayment);
$('pay-button').addEventListener('click', pay);

loadTab().then(() => {
  drawCategories();
  $('featured').replaceChildren(...featured.map(id => productCard(byProductId.get(id))));
  drawCatalog();
  drawBadge();
  $('search').disabled = false;
  $('cart-button').disabled = false;
  for (const label of document.querySelectorAll('.shop-address')) label.textContent = pickupAddress;
  drawOrderCard();
});
