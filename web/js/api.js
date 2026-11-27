// Talks to the NurseryLink REST API through API Gateway.
// The access token is kept in memory only; the refresh token in sessionStorage
// (cleared when the tab closes) so a page reload keeps the user logged in.
const config = window.NURSERYLINK_CONFIG || {};
let accessToken = null;
const RT_KEY = 'nl_refresh';

export class ApiError extends Error {
  constructor(status, code, message, details, requestId) {
    super(message); this.status = status; this.code = code; this.details = details; this.requestId = requestId;
  }
}

export const session = {
  set(tokens) {
    accessToken = tokens.accessToken || accessToken;
    if (tokens.refreshToken) { try { sessionStorage.setItem(RT_KEY, tokens.refreshToken); } catch (_) { /* ignore */ } }
  },
  clear() { accessToken = null; try { sessionStorage.removeItem(RT_KEY); } catch (_) { /* ignore */ } },
  hasRefresh() { try { return Boolean(sessionStorage.getItem(RT_KEY)); } catch (_) { return false; } },
  refreshToken() { try { return sessionStorage.getItem(RT_KEY); } catch (_) { return null; } },
};

async function raw(method, path, body, withAuth) {
  const headers = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (withAuth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  let res;
  try {
    res = await fetch(`${config.apiBaseUrl}${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (_) {
    throw new ApiError(0, 'NETWORK', 'Cannot reach the server. Is Floci running?');
  }
  if (res.status === 204) return null;
  let data = null;
  try { data = await res.json(); } catch (_) { data = null; }
  if (!res.ok) {
    const e = (data && data.error) || {};
    const fallback = res.status === 401 ? 'Please log in again.' : res.status === 403 ? 'You are not allowed to do this.' : `Request failed (${res.status}).`;
    throw new ApiError(res.status, e.code || `HTTP_${res.status}`, e.message || (data && data.message) || fallback, e.details, e.requestId);
  }
  return data;
}

export async function refresh() {
  const rt = session.refreshToken();
  if (!rt) return false;
  try {
    const out = await raw('POST', '/api/auth/refresh', { refreshToken: rt }, false);
    session.set({ accessToken: out.accessToken });
    return true;
  } catch (_) { session.clear(); return false; }
}

// Calls the API; on 401 tries one silent refresh, then repeats the call once.
export async function api(method, path, body) {
  try {
    return await raw(method, path, body, true);
  } catch (e) {
    if (e.status === 401 && path !== '/api/auth/refresh' && (await refresh())) return raw(method, path, body, true);
    throw e;
  }
}

export const publicApi = (method, path, body) => raw(method, path, body, false);
export const siteKey = () => config.turnstileSiteKey;
