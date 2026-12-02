'use strict';

const MIN_PASSWORD_LENGTH = 4;
const MAX_SITES = 1000;

const subtitle = document.querySelector('#subtitle');
const screens = {
  setup: document.querySelector('#setup-screen'),
  login: document.querySelector('#login-screen'),
  main: document.querySelector('#main-screen'),
};

const subtitles = {
  setup: 'Придумайте мастер-пароль',
  login: 'Введите мастер-пароль',
  main: 'Управление блокировкой',
};

function showScreen(name) {
  Object.entries(screens).forEach(([key, screen]) => {
    screen.hidden = key !== name;
  });
  subtitle.textContent = subtitles[name];
}

const ALLOWED_DELAYS = [0, 5, 10, 15, 30];

function readState() {
  return chrome.storage.local.get({
    passwordHash: '',
    passwordSalt: '',
    blockedSites: null,
    blockedDomains: [],
  });
}

function normalizeSites(state) {
  const source = Array.isArray(state.blockedSites)
    ? state.blockedSites
    : (Array.isArray(state.blockedDomains) ? state.blockedDomains : []);
  const sites = [];
  const seen = new Set();
  source.forEach((item) => {
    const domain = typeof item === 'string' ? item : item && item.domain;
    if (!domain || seen.has(domain)) return;
    seen.add(domain);
    const delayMinutes = item && ALLOWED_DELAYS.includes(item.delayMinutes) ? item.delayMinutes : 0;
    const unlockAt = item && Number.isFinite(item.unlockAt) ? item.unlockAt : null;
    sites.push({ domain, delayMinutes, unlockAt });
  });
  return sites;
}

function formatCountdown(unlockAt) {
  const totalSeconds = Math.max(0, Math.ceil((unlockAt - Date.now()) / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function bytesToHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

function createSalt() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function hashPassword(password, salt) {
  const data = new TextEncoder().encode(`${salt}:${password}`);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(digest);
}

function hashesMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) {
    return false;
  }
  let diff = 0;
  for (let index = 0; index < left.length; index += 1) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

function setMessage(element, text, type) {
  element.hidden = !text;
  element.textContent = text || '';
  element.className = type ? `message ${type}` : 'message';
}

function setFormBusy(form, busy) {
  form.querySelectorAll('input, button').forEach((control) => {
    control.disabled = busy;
  });
}

async function sendCommand(type, payload) {
  const response = await chrome.runtime.sendMessage({ type, ...payload });
  if (!response || !response.ok) {
    throw new Error(response?.error || 'Не удалось обновить блокировку. Попробуйте ещё раз.');
  }
}

async function syncRules() {
  await sendCommand('sync-rules');
}

function passwordError(password, confirmation) {
  if (!password || !confirmation) return 'Введите пароль';
  if (password.length < MIN_PASSWORD_LENGTH) {
    return 'Пароль должен содержать не менее 4 символов';
  }
  if (password !== confirmation) return 'Пароли не совпадают';
  return '';
}

const setupForm = document.querySelector('#setup-form');
const setupMessage = document.querySelector('#setup-message');

setupForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = document.querySelector('#setup-password').value;
  const confirmation = document.querySelector('#setup-confirm').value;
  const error = passwordError(password, confirmation);
  if (error) {
    setMessage(setupMessage, error, 'error');
    return;
  }

  setFormBusy(setupForm, true);
  try {
    const passwordSalt = createSalt();
    const passwordHash = await hashPassword(password, passwordSalt);
    await chrome.storage.local.set({
      passwordHash,
      passwordSalt,
      blockedSites: [],
    });
    await chrome.storage.local.remove(['blockedDomains', 'pendingUnlocks']);
    try {
      await syncRules();
    } catch (syncError) {
      console.error(syncError);
    }
    setupForm.reset();
    setMessage(setupMessage, '', '');
    await openManager();
  } catch (saveError) {
    setMessage(setupMessage, 'Не удалось сохранить пароль. Попробуйте ещё раз.', 'error');
    console.error(saveError);
  } finally {
    setFormBusy(setupForm, false);
  }
});

const loginForm = document.querySelector('#login-form');
const loginPassword = document.querySelector('#login-password');
const loginMessage = document.querySelector('#login-message');

loginForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const password = loginPassword.value;
  if (!password) {
    setMessage(loginMessage, 'Введите пароль', 'error');
    return;
  }

  setFormBusy(loginForm, true);
  try {
    const state = await readState();
    const hash = await hashPassword(password, state.passwordSalt);
    if (!hashesMatch(hash, state.passwordHash)) {
      setMessage(loginMessage, 'Неверный пароль', 'error');
      loginPassword.select();
      return;
    }
    loginForm.reset();
    setMessage(loginMessage, '', '');
    await openManager();
  } catch (loginError) {
    setMessage(loginMessage, 'Не удалось проверить пароль. Попробуйте ещё раз.', 'error');
    console.error(loginError);
  } finally {
    setFormBusy(loginForm, false);
  }
});

const siteList = document.querySelector('#site-list');
const count = document.querySelector('#count');
const mainMessage = document.querySelector('#main-message');
const addForm = document.querySelector('#add-form');
const domainInput = document.querySelector('#domain-input');
const unlockDelay = document.querySelector('#unlock-delay');
const managerPanel = document.querySelector('#manager-panel');
const passwordPanel = document.querySelector('#password-form');
const passwordMessage = document.querySelector('#password-message');

function renderSites(sites) {
  siteList.replaceChildren();
  count.textContent = sites.length ? `В списке: ${sites.length}` : '';

  if (sites.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = 'Список пуст. Добавьте домен, чтобы заблокировать сайт.';
    siteList.appendChild(empty);
    return;
  }

  sites.forEach((site) => {
    const counting = site.unlockAt !== null;
    const row = document.createElement('div');
    row.className = counting ? 'site scheduled counting' : 'site';

    const main = document.createElement('div');
    main.className = 'site-main';
    const info = document.createElement('div');
    info.className = 'site-info';

    const name = document.createElement('span');
    name.className = 'site-name';
    name.textContent = site.domain;
    name.title = site.domain;

    const meta = document.createElement('div');
    meta.className = 'site-meta';
    if (counting) {
      meta.dataset.unlockAt = String(site.unlockAt);
      meta.textContent = `Осталось: ${formatCountdown(site.unlockAt)}`;
    } else {
      meta.textContent = `(задержка: ${site.delayMinutes} мин)`;
    }

    info.append(name, meta);
    main.appendChild(info);

    if (!counting) {
      const unlockButton = document.createElement('button');
      unlockButton.type = 'button';
      unlockButton.className = 'btn btn-danger btn-small';
      unlockButton.textContent = 'Разблокировать';
      unlockButton.setAttribute('aria-label', `Разблокировать ${site.domain}`);
      unlockButton.addEventListener('click', () => requestUnlock(site.domain));
      main.appendChild(unlockButton);
    }

    row.appendChild(main);

    if (counting) {
      const cancelButton = document.createElement('button');
      cancelButton.type = 'button';
      cancelButton.className = 'btn btn-ghost btn-small';
      cancelButton.textContent = 'Отменить разблокировку';
      cancelButton.setAttribute('aria-label', `Отменить разблокировку ${site.domain}`);
      cancelButton.addEventListener('click', () => cancelUnlock(site.domain));
      row.appendChild(cancelButton);
    }

    siteList.appendChild(row);
  });
}

async function loadManager({ preserveMessage = false } = {}) {
  try {
    await sendCommand('reconcile');
  } catch (error) {
    console.error(error);
  }
  const state = await readState();
  const sites = normalizeSites(state);
  renderSites(sites);
  if (!preserveMessage) setMessage(mainMessage, '', '');
  return sites;
}

async function openManager() {
  await loadManager();
  managerPanel.hidden = false;
  passwordPanel.hidden = true;
  passwordPanel.reset();
  setMessage(passwordMessage, '', '');
  showScreen('main');
  domainInput.focus();
}

addForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const parsed = normalizeDomain(domainInput.value);
  if (!parsed.ok) {
    setMessage(mainMessage, parsed.error, 'error');
    return;
  }

  const delayMinutes = Number(unlockDelay.value);
  if (!ALLOWED_DELAYS.includes(delayMinutes)) {
    setMessage(mainMessage, 'Выберите задержку разблокировки', 'error');
    return;
  }

  setFormBusy(addForm, true);
  try {
    const sites = normalizeSites(await readState());
    if (sites.some((site) => site.domain === parsed.domain)) {
      setMessage(mainMessage, 'Этот сайт уже в списке', 'error');
      return;
    }
    if (sites.length >= MAX_SITES) {
      setMessage(mainMessage, 'Можно заблокировать не больше 1000 сайтов', 'error');
      return;
    }

    const next = [
      { domain: parsed.domain, delayMinutes, unlockAt: null },
      ...sites,
    ];
    await chrome.storage.local.set({ blockedSites: next });
    await chrome.storage.local.remove(['blockedDomains', 'pendingUnlocks']);
    await syncRules();
    domainInput.value = '';
    unlockDelay.value = '0';
    await loadManager({ preserveMessage: true });
    setMessage(
      mainMessage,
      delayMinutes === 0
        ? 'Сайт заблокирован без задержки разблокировки'
        : `Сайт заблокирован. Задержка разблокировки: ${delayMinutes} мин`,
      'success',
    );
  } catch (addError) {
    setMessage(mainMessage, addError.message || 'Не удалось заблокировать сайт', 'error');
  } finally {
    setFormBusy(addForm, false);
    domainInput.focus();
  }
});

async function requestUnlock(domain) {
  setMessage(mainMessage, '', '');
  try {
    const before = normalizeSites(await readState()).find((site) => site.domain === domain);
    await sendCommand('start-unlock', { domain });
    await loadManager({ preserveMessage: true });
    setMessage(
      mainMessage,
      before && before.delayMinutes > 0
        ? 'Отсчёт разблокировки запущен'
        : 'Сайт разблокирован',
      'success',
    );
  } catch (unlockError) {
    setMessage(mainMessage, unlockError.message || 'Не удалось разблокировать сайт', 'error');
  }
}

async function cancelUnlock(domain) {
  setMessage(mainMessage, '', '');
  try {
    await sendCommand('cancel-unlock', { domain });
    await loadManager({ preserveMessage: true });
    setMessage(mainMessage, 'Разблокировка отменена. Сайт остаётся заблокированным', 'success');
  } catch (cancelError) {
    setMessage(mainMessage, cancelError.message || 'Не удалось отменить разблокировку', 'error');
  }
}

function showPasswordForm() {
  managerPanel.hidden = true;
  passwordPanel.hidden = false;
  subtitle.textContent = 'Смена пароля';
  passwordPanel.reset();
  setMessage(passwordMessage, '', '');
  document.querySelector('#old-password').focus();
}

function showManagerPanel() {
  passwordPanel.hidden = true;
  passwordPanel.reset();
  managerPanel.hidden = false;
  subtitle.textContent = subtitles.main;
  setMessage(passwordMessage, '', '');
}

document.querySelector('#toggle-password').addEventListener('click', showPasswordForm);

document.querySelector('#cancel-password').addEventListener('click', showManagerPanel);

passwordPanel.addEventListener('submit', async (event) => {
  event.preventDefault();
  const current = document.querySelector('#old-password').value;
  const next = document.querySelector('#new-password').value;
  const confirmation = document.querySelector('#confirm-password').value;

  if (!current) {
    setMessage(passwordMessage, 'Введите пароль', 'error');
    return;
  }

  const error = passwordError(next, confirmation);
  if (error) {
    setMessage(passwordMessage, error, 'error');
    return;
  }
  if (current === next) {
    setMessage(passwordMessage, 'Новый пароль должен отличаться от текущего', 'error');
    return;
  }

  setFormBusy(passwordPanel, true);
  try {
    const state = await readState();
    const currentHash = await hashPassword(current, state.passwordSalt);
    if (!hashesMatch(currentHash, state.passwordHash)) {
      setMessage(passwordMessage, 'Неверный пароль', 'error');
      return;
    }

    const passwordSalt = createSalt();
    const passwordHash = await hashPassword(next, passwordSalt);
    await chrome.storage.local.set({ passwordHash, passwordSalt });
    showManagerPanel();
    setMessage(mainMessage, 'Пароль изменён', 'success');
  } catch (changeError) {
    setMessage(passwordMessage, 'Не удалось сменить пароль. Попробуйте ещё раз.', 'error');
    console.error(changeError);
  } finally {
    setFormBusy(passwordPanel, false);
  }
});

function clearMessageOnInput(root, message) {
  root.addEventListener('input', () => {
    if (!message.hidden) setMessage(message, '', '');
  });
}

clearMessageOnInput(setupForm, setupMessage);
clearMessageOnInput(loginForm, loginMessage);
clearMessageOnInput(domainInput, mainMessage);
clearMessageOnInput(passwordPanel, passwordMessage);

setInterval(() => {
  if (managerPanel.hidden) return;
  const labels = document.querySelectorAll('[data-unlock-at]');
  if (labels.length === 0) return;

  let due = false;
  labels.forEach((label) => {
    const unlockAt = Number(label.dataset.unlockAt);
    if (Date.now() >= unlockAt) due = true;
    else label.textContent = `Осталось: ${formatCountdown(unlockAt)}`;
  });

  if (due) {
    loadManager({ preserveMessage: true }).catch((error) => console.error(error));
  }
}, 1000);

async function init() {
  try {
    const state = await readState();
    if (!state.passwordHash || !state.passwordSalt) {
      showScreen('setup');
      document.querySelector('#setup-password').focus();
      return;
    }
    showScreen('login');
    loginPassword.focus();
  } catch (error) {
    showScreen('setup');
    setMessage(setupMessage, 'Не удалось открыть хранилище расширения.', 'error');
    console.error(error);
  }
}

init();
