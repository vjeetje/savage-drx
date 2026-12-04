// Savage DRX — Configurable WebSocket-to-UDP Bridge Origin Helper
// Localhost / 127.0.0.1 uses same-origin server.py.
// Static hosts (e.g., https://vjeetje.github.io/savage-drx/) can connect to a hosted
// HTTPS/WSS bridge via DEFAULT_CLOUD_BRIDGE_URL or `?bridge=https://your-bridge-host`.

export const DEFAULT_CLOUD_BRIDGE_URL = 'https://35.211.163.12.sslip.io';

function sanitizeBridgeOrigin(raw) {
  const str = String(raw || '').trim();
  if (!str) return '';
  try {
    const u = new URL(str);
    const isHttps = u.protocol === 'https:';
    const isLocalHttp =
      u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost');
    if (!isHttps && !isLocalHttp) return '';
    return u.origin;
  } catch {
    return '';
  }
}

export function resolveBridgeHttpOrigin() {
  const loc =
    (typeof globalThis !== 'undefined' && (globalThis.location || globalThis.window?.location)) ||
    null;
  if (loc && typeof loc.search === 'string') {
    try {
      const qs = new URLSearchParams(loc.search);
      const fromQuery = sanitizeBridgeOrigin(qs.get('bridge'));
      if (fromQuery) return fromQuery;
    } catch {
      // ignore malformed query
    }
  }
  const isLocalHost =
    loc && (loc.hostname === '127.0.0.1' || loc.hostname === 'localhost');
  if (!isLocalHost && DEFAULT_CLOUD_BRIDGE_URL) {
    const configured = sanitizeBridgeOrigin(DEFAULT_CLOUD_BRIDGE_URL);
    if (configured) return configured;
  }
  if (!loc || !loc.host) return null;
  const proto = loc.protocol === 'https:' ? 'https:' : 'http:';
  return `${proto}//${loc.host}`;
}

export function resolveBridgeWsUrl() {
  const httpOrigin = resolveBridgeHttpOrigin();
  if (!httpOrigin) return null;
  try {
    const u = new URL(httpOrigin);
    const wsProto = u.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${wsProto}//${u.host}/ws`;
  } catch {
    return null;
  }
}

export function isCrossOriginBridge() {
  const loc =
    (typeof globalThis !== 'undefined' && (globalThis.location || globalThis.window?.location)) ||
    null;
  const target = resolveBridgeHttpOrigin();
  if (!loc || !loc.origin || !target) return false;
  return target !== loc.origin;
}

export function bridgeFetchCredentials() {
  return isCrossOriginBridge() ? 'include' : 'same-origin';
}

export function bridgeApiUrl(path) {
  const cleanPath = String(path || '').startsWith('/') ? path : `/${path}`;
  const origin = resolveBridgeHttpOrigin();
  return origin ? `${origin}${cleanPath}` : cleanPath;
}

export function resolveBridgeAssetUrl(url) {
  const str = String(url || '').trim();
  if (!str) return null;
  if (/^(?:https?:|data:|blob:)/i.test(str)) return str;
  if (str.startsWith('/')) {
    const origin = resolveBridgeHttpOrigin();
    return origin ? `${origin}${str}` : str;
  }
  return str;
}
