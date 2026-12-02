'use strict';

const MAX_RULES = 1000;
const ALLOWED_DELAYS = [0, 5, 10, 15, 30];

function alarmName(domain) {
  return `unlock:${domain}`;
}

function isRuleDomain(domain) {
  return typeof domain === 'string'
    && domain.length > 0
    && domain.length <= 253
    && /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(domain);
}

function normalizeSite(item) {
  const domain = typeof item === 'string' ? item : item && item.domain;
  if (!isRuleDomain(domain)) return null;
  const delayMinutes = item && ALLOWED_DELAYS.includes(item.delayMinutes) ? item.delayMinutes : 0;
  const unlockAt = item && Number.isFinite(item.unlockAt) ? item.unlockAt : null;
  return { domain, delayMinutes, unlockAt };
}

async function readSites() {
  const stored = await chrome.storage.local.get({
    blockedSites: null,
    blockedDomains: [],
  });
  const source = Array.isArray(stored.blockedSites)
    ? stored.blockedSites
    : stored.blockedDomains;
  const sites = [];
  const seen = new Set();
  (Array.isArray(source) ? source : []).forEach((item) => {
    const site = normalizeSite(item);
    if (!site || seen.has(site.domain)) return;
    seen.add(site.domain);
    sites.push(site);
  });
  return sites.slice(0, MAX_RULES);
}

async function writeSites(sites) {
  await chrome.storage.local.set({ blockedSites: sites });
  await chrome.storage.local.remove(['blockedDomains', 'pendingUnlocks']);
}

function buildRule(domain, id) {
  const page = chrome.runtime.getURL('blocked.html');
  return {
    id,
    priority: 1,
    action: {
      type: 'redirect',
      redirect: {
        regexSubstitution: `${page}?domain=${encodeURIComponent(domain)}#\\0`,
      },
    },
    condition: {
      requestDomains: [domain],
      regexFilter: '^.+$',
      resourceTypes: ['main_frame'],
    },
  };
}

async function syncRules(sites) {
  const existing = await chrome.declarativeNetRequest.getDynamicRules();
  const removeRuleIds = existing.map((rule) => rule.id);
  const addRules = sites.map((site, index) => buildRule(site.domain, index + 1));
  if (removeRuleIds.length === 0 && addRules.length === 0) return;
  await chrome.declarativeNetRequest.updateDynamicRules({ removeRuleIds, addRules });
}

let queue = Promise.resolve();

function enqueue(task) {
  queue = queue.catch(() => {}).then(task);
  return queue;
}

async function reconcile() {
  const sites = await readSites();
  const now = Date.now();
  const kept = [];

  await Promise.all(sites.map(async (site) => {
    if (site.unlockAt === null || site.unlockAt > now) return;
    await chrome.alarms.clear(alarmName(site.domain));
  }));

  sites.forEach((site) => {
    if (site.unlockAt !== null && site.unlockAt <= now) return;
    kept.push(site);
  });

  await writeSites(kept);
  await syncRules(kept);

  await Promise.all(kept.map(async (site) => {
    const name = alarmName(site.domain);
    if (site.unlockAt === null) {
      await chrome.alarms.clear(name);
      return;
    }
    await chrome.alarms.create(name, { when: site.unlockAt });
  }));
}

async function startUnlock(domain) {
  if (!isRuleDomain(domain)) throw new Error('Некорректный домен');
  const sites = await readSites();
  const site = sites.find((item) => item.domain === domain);
  if (!site) throw new Error('Этого сайта нет в списке');
  if (site.unlockAt !== null) return;

  if (site.delayMinutes === 0) {
    const next = sites.filter((item) => item.domain !== domain);
    await writeSites(next);
    await chrome.alarms.clear(alarmName(domain));
    await syncRules(next);
    return;
  }

  site.unlockAt = Date.now() + site.delayMinutes * 60 * 1000;
  await writeSites(sites);
  await chrome.alarms.create(alarmName(domain), { when: site.unlockAt });
}

async function cancelUnlock(domain) {
  if (!isRuleDomain(domain)) return;
  const sites = await readSites();
  const site = sites.find((item) => item.domain === domain);
  if (!site || site.unlockAt === null) return;
  site.unlockAt = null;
  await writeSites(sites);
  await chrome.alarms.clear(alarmName(domain));
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (!alarm.name.startsWith('unlock:')) return;
  enqueue(reconcile).catch((error) => {
    console.error('WebControl: не удалось снять блокировку', error);
  });
});

chrome.runtime.onInstalled.addListener(() => {
  enqueue(reconcile).catch((error) => {
    console.error('WebControl: не удалось применить правила', error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  enqueue(reconcile).catch((error) => {
    console.error('WebControl: не удалось применить правила', error);
  });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return undefined;

  const tasks = {
    reconcile: () => enqueue(reconcile),
    'sync-rules': () => enqueue(reconcile),
    'start-unlock': () => enqueue(() => startUnlock(message.domain)),
    'cancel-unlock': () => enqueue(() => cancelUnlock(message.domain)),
  };
  const task = tasks[message.type];
  if (!task) return undefined;

  task()
    .then(() => sendResponse({ ok: true }))
    .catch((error) => {
      console.error('WebControl:', error);
      sendResponse({
        ok: false,
        error: error && error.message ? error.message : 'Не удалось обновить блокировку',
      });
    });

  return true;
});

enqueue(reconcile).catch((error) => {
  console.error('WebControl: не удалось восстановить таймеры', error);
});
