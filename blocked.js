'use strict';

function hostnameFrom(value) {
  try {
    return new URL(value).hostname.replace(/\.$/, '').toLowerCase();
  } catch (error) {
    return '';
  }
}

function decodeSafe(value) {
  try {
    return decodeURIComponent(value);
  } catch (error) {
    return value;
  }
}

const params = new URLSearchParams(location.search);
const ruleDomain = hostnameFrom(`http://${params.get('domain') || ''}`);
const originalUrl = location.hash.length > 1 ? location.hash.slice(1) : '';
const visitedHost = hostnameFrom(originalUrl) || hostnameFrom(decodeSafe(originalUrl));
const domain = visitedHost || ruleDomain;

const domainElement = document.querySelector('#domain');
const urlElement = document.querySelector('#url');
const details = document.querySelector('#details');

if (domain) {
  domainElement.hidden = false;
  domainElement.textContent = domain;
  document.title = `${domain} — заблокирован`;
  details.textContent = 'Переход на этот адрес остановлен расширением WebControl.';
}

if (originalUrl && hostnameFrom(originalUrl)) {
  urlElement.hidden = false;
  urlElement.textContent = originalUrl;
}

document.querySelector('#back').addEventListener('click', () => {
  if (history.length > 1) {
    history.back();
    return;
  }
  window.close();
});
