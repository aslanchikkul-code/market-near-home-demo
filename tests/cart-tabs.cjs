const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const {existsSync} = require('node:fs');
const {mkdtemp, readFile, realpath, rm} = require('node:fs/promises');
const {tmpdir} = require('node:os');
const {dirname, join, resolve} = require('node:path');
const {test} = require('node:test');
const {setTimeout: delay} = require('node:timers/promises');
const {pathToFileURL} = require('node:url');

async function waitFor(check, description, timeout = 15000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const result = await check();
    if (result) return result;
    await delay(100);
  }
  throw new Error('Не дождались: ' + description);
}

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((connected, fail) => {
    socket.addEventListener('open', connected, {once: true});
    socket.addEventListener('error', () => fail(new Error('Не удалось подключиться к Chrome.')), {once: true});
  });
  const pending = new Map();
  let nextId = 0;
  socket.addEventListener('message', event => {
    const response = JSON.parse(event.data);
    pending.get(response.id)?.(response);
  });

  function send(method, params = {}, sessionId) {
    return new Promise((done, fail) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        pending.delete(id);
        fail(new Error('Chrome не ответил на ' + method));
      }, 15000);
      pending.set(id, response => {
        clearTimeout(timer);
        pending.delete(id);
        if (response.error) fail(new Error(response.error.message));
        else done(response.result);
      });
      socket.send(JSON.stringify({id, method, params, sessionId}));
    });
  }

  return {send, close: () => socket.close()};
}

async function openTab(browser, url) {
  const {targetId} = await browser.send('Target.createTarget', {url: 'about:blank'});
  const {sessionId} = await browser.send('Target.attachToTarget', {targetId, flatten: true});
  const send = (method, params) => browser.send(method, params, sessionId);

  async function run(fn, ...args) {
    const expression = '(' + fn.toString() + ')(...' + JSON.stringify(args) + ')';
    const {result, exceptionDetails} = await send('Runtime.evaluate', {expression, returnByValue: true});
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  function ready(previousLoad) {
    return waitFor(async () => {
      const result = await run(previous => performance.timeOrigin !== previous &&
        Boolean(document.querySelector('#products .product')), previousLoad ?? null).catch(() => false);
      return result;
    }, 'загрузки каталога');
  }

  await send('Page.navigate', {url});
  await ready();
  return {
    run,
    async reload() {
      const previousLoad = await run(() => performance.timeOrigin);
      await send('Page.reload');
      await ready(previousLoad);
    }
  };
}

function addProduct(tab, name, quantity) {
  return tab.run((name, quantity) => {
    const card = [...document.querySelectorAll('#products .product')]
      .find(product => product.querySelector('h3').textContent === name);
    card.querySelector('[data-action="add"]').click();
    for (let i = 1; i < quantity; i++) card.querySelector('[data-action="increase"]').click();
  }, name, quantity);
}

function cartContents(tab) {
  return tab.run(() => {
    document.getElementById('cart-button').click();
    const contents = [...document.querySelectorAll('#cart-lines .cart-line')].map(line => ({
      name: line.querySelector('.cart-label strong').textContent,
      quantity: Number(line.querySelector('.stepper span').textContent)
    }));
    document.getElementById('shop-dialog').close();
    return contents;
  });
}

async function withBrowser(scenario) {
  const chromePath = [process.env.CHROME_PATH, ...['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA']
    .filter(key => process.env[key])
    .map(key => join(process.env[key], 'Google', 'Chrome', 'Application', 'chrome.exe'))]
    .find(path => path && existsSync(path));
  assert.ok(chromePath, 'Укажите путь к Chrome в переменной CHROME_PATH.');
  const tempRoot = await realpath(tmpdir());
  const profile = await mkdtemp(join(tempRoot, 'market-cart-test-'));
  const chrome = spawn(chromePath, [
    '--headless', '--disable-gpu', '--disable-background-networking', '--disable-crashpad-for-testing',
    '--no-first-run', '--no-default-browser-check', '--disable-extensions',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], {windowsHide: true, stdio: ['ignore', 'ignore', 'pipe']});
  let chromeLog = '';
  let launchError;
  chrome.stderr.setEncoding('utf8').on('data', chunk => {
    chromeLog = (chromeLog + chunk).slice(-3000);
  });
  chrome.on('error', error => { launchError = error; });
  let browser;
  try {
    let endpoint;
    try {
      endpoint = await waitFor(() => {
        if (launchError) throw launchError;
        if (chrome.exitCode !== null) throw new Error('Chrome завершился с кодом ' + chrome.exitCode);
        return readFile(join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
      }, 'запуска Chrome', 60000);
    } catch (error) {
      throw new Error(error.message + (chromeLog ? '\n' + chromeLog : ''));
    }
    const [port, path] = endpoint.trim().split(/\s+/);
    browser = await connect('ws://127.0.0.1:' + port + path);
    const url = pathToFileURL(resolve(__dirname, '..', 'index.html')).href;
    await scenario(() => openTab(browser, url));
  } finally {
    if (browser) {
      await browser.send('Browser.close').catch(() => {});
      browser.close();
    }
    if (chrome.exitCode === null) chrome.kill();
    const actualProfile = await realpath(profile);
    if (dirname(actualProfile) === tempRoot) {
      await rm(actualProfile, {recursive: true, force: true, maxRetries: 4});
    }
  }
}

test('После обновления вкладки сохраняют разные корзины', {timeout: 120000}, async () => {
  await withBrowser(async open => {
    const firstTab = await open();
    await addProduct(firstTab, 'Хлеб ржаной', 5);
    const secondTab = await open();
    assert.deepEqual(await cartContents(secondTab), [], 'Новая вкладка должна открыть пустую корзину.');
    await addProduct(secondTab, 'Молоко 3,2%', 2);

    await firstTab.reload();
    await secondTab.reload();
    assert.deepEqual(await cartContents(firstTab), [{name: 'Хлеб ржаной', quantity: 5}]);
    assert.deepEqual(await cartContents(secondTab), [{name: 'Молоко 3,2%', quantity: 2}]);
  });
});

test('После ошибки сохранения повтор добавляет товар только один раз', {timeout: 120000}, async () => {
  await withBrowser(async open => {
    const tab = await open();
    await addProduct(tab, 'Молоко 3,2%', 2);

    // Следующая запись в хранилище завершится ошибкой, последующие снова работают.
    await tab.run(() => {
      const original = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        Storage.prototype.setItem = original;
        throw new DOMException('Учебный сбой сохранения', 'QuotaExceededError');
      };
    });
    await addProduct(tab, 'Хлеб ржаной', 1);
    const failed = await tab.run(() => ({
      count: Number(document.getElementById('cart-count').textContent),
      message: document.getElementById('toast-message').textContent,
      retryVisible: !document.getElementById('toast').hidden && !document.getElementById('toast-retry').hidden
    }));
    assert.equal(failed.count, 2, 'Ошибка не должна увеличивать счётчик.');
    assert.equal(failed.message, 'Не удалось добавить товар в корзину. Попробуйте снова.');
    assert.ok(failed.retryVisible, 'Покупатель должен увидеть кнопку повтора.');

    await tab.run(() => document.getElementById('toast-retry').click());
    const recovered = await tab.run(() => ({
      count: Number(document.getElementById('cart-count').textContent),
      errorHidden: document.getElementById('toast').hidden
    }));
    assert.equal(recovered.count, 3, 'Повтор должен добавить ровно одну единицу.');
    assert.ok(recovered.errorHidden, 'После успеха уведомление об ошибке должно исчезнуть.');

    await tab.reload();
    assert.deepEqual(await cartContents(tab), [
      {name: 'Молоко 3,2%', quantity: 2},
      {name: 'Хлеб ржаной', quantity: 1}
    ]);
  });
});

test('Оформление заказа очищает корзину только в своей вкладке', {timeout: 120000}, async () => {
  await withBrowser(async open => {
    const firstTab = await open();
    await addProduct(firstTab, 'Хлеб ржаной', 5);
    const secondTab = await open();
    await addProduct(secondTab, 'Молоко 3,2%', 2);

    await firstTab.run(() => {
      document.getElementById('cart-button').click();
      document.getElementById('checkout-button').click();
      const checkout = document.getElementById('checkout');
      checkout.querySelector('input[value="pickup"]').click();
      checkout.elements.lastName.value = 'Тестов';
      checkout.elements.firstName.value = 'Покупатель';
      document.getElementById('payment-button').click();
      document.getElementById('pay-button').click();
    });

    await firstTab.reload();
    await secondTab.reload();
    assert.deepEqual(await cartContents(firstTab), []);
    assert.deepEqual(await cartContents(secondTab), [{name: 'Молоко 3,2%', quantity: 2}]);

    const order = await firstTab.run(() => ({
      visible: !document.getElementById('order-card').hidden,
      products: [...document.querySelectorAll('#order-items li')].map(item => item.firstElementChild.textContent)
    }));
    assert.ok(order.visible, 'Оформленный заказ должен сохраняться после обновления.');
    assert.deepEqual(order.products, ['Хлеб ржаной']);
    assert.equal(await secondTab.run(() => document.getElementById('order-card').hidden), true,
      'Заказ первой вкладки не должен появиться во второй.');
  });
});
