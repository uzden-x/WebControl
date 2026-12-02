'use strict';

function normalizeDomain(input) {
  const invalid = { ok: false, error: 'Введите корректный домен, например youtube.com' };

  if (typeof input !== 'string') return invalid;

  let value = input.trim().replace(/[\u200B-\u200D\uFEFF]/g, '');
  if (!value) {
    return { ok: false, error: 'Введите домен, например youtube.com' };
  }

  value = value.replace(/^\*\./, '');

  if (value.startsWith('//')) {
    value = `http:${value}`;
  } else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    value = `http://${value}`;
  }

  let hostname = '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return invalid;
    hostname = url.hostname;
  } catch (error) {
    return invalid;
  }

  hostname = hostname.toLowerCase().replace(/\.$/, '');
  if (hostname.startsWith('www.')) hostname = hostname.slice(4);

  if (hostname.length === 0 || hostname.length > 253) return invalid;
  if (/^\d{1,3}(?:\.\d{1,3}){3}$/.test(hostname)) return invalid;

  const labels = hostname.split('.');
  if (labels.length < 2) return invalid;

  const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
  if (!labels.every((label) => labelPattern.test(label))) return invalid;
  if (!/[a-z]/.test(labels[labels.length - 1])) return invalid;

  return { ok: true, domain: hostname };
}
