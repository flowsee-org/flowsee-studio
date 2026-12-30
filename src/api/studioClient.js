export const appId = 'studio';
const base = `/api/apps/${appId}`;
const tokenKey = 'studio_access_token';
const BASE_POLL_MS = 3000;
const MAX_POLL_MS = 30000;

function buildHeaders({ body, etag } = {}) {
  const token = localStorage.getItem(tokenKey);
  const multipart = body instanceof FormData;
  return {
    Accept: 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(etag ? { 'If-None-Match': etag } : {}),
    ...(!multipart && body !== undefined ? { 'Content-Type': 'application/json' } : {}),
  };
}

export async function requestWithMeta(path, method = 'GET', body, options = {}) {
  const multipart = body instanceof FormData;
  const normalizedMethod = String(method || 'GET').toUpperCase();
  const res = await fetch(path, {
    method: normalizedMethod,
    ...(normalizedMethod === 'GET' ? { cache: 'no-cache' } : {}),
    headers: buildHeaders({ body, etag: options.etag }),
    body: body === undefined ? undefined : multipart ? body : JSON.stringify(body),
  });
  if (res.status === 304) {
    return { notModified: true, status: 304, etag: res.headers.get('etag') || options.etag || null, data: undefined };
  }
  let data;
  try {
    if (!res.headers.get('content-type')?.includes('application/json')) throw new Error('Invalid response type');
    data = await res.json();
  } catch {
    throw Object.assign(new Error('ارتباط با سرویس استودیو برقرار نیست. کمی بعد دوباره تلاش کنید؛ اگر مشکل ادامه داشت با مدیر سیستم تماس بگیرید.'), {
      status: res.status, code: 'STUDIO_INVALID_RESPONSE',
    });
  }
  if (!res.ok) throw Object.assign(new Error(data.message || 'Request failed'), { status: res.status, data });
  return { notModified: false, status: res.status, etag: res.headers.get('etag') || null, data };
}

export async function request(path, method = 'GET', body) {
  const result = await requestWithMeta(path, method, body);
  return result.data;
}

const setToken = token => localStorage.setItem(tokenKey, token);
async function authenticate(action, body) {
  const data = await request(`${base}/auth/${action}`, 'POST', body);
  if (data.access_token) setToken(data.access_token);
  return data;
}
/** @param {string} name */
const entity = name => {
  const path = `${base}/entities/${encodeURIComponent(name)}`;
  const buildListPath = (sort = undefined, limit = undefined, skip = undefined, fields = undefined) => {
    const params = typeof sort === 'object' ? sort : { sort, limit, skip, fields };
    const query = new URLSearchParams(Object.entries(params || {}).filter(([, v]) => v !== undefined));
    const qs = query.toString();
    return qs ? `${path}?${qs}` : path;
  };
  const list = (sort = undefined, limit = undefined, skip = undefined, fields = undefined) =>
    request(buildListPath(sort, limit, skip, fields));
  return {
    list,
    filter: (q, sort, limit, skip) => list({ q: JSON.stringify(q), sort, limit, skip }),
    get: id => request(`${path}/${encodeURIComponent(id)}`),
    create: body => request(path, 'POST', body),
    update: (id, body) => request(`${path}/${encodeURIComponent(id)}`, 'PUT', body),
    delete: id => request(`${path}/${encodeURIComponent(id)}`, 'DELETE'),
    subscribe(callback) {
      let stopped = false;
      let timer = null;
      let lastEtag = null;
      let previous = undefined;
      let delayMs = BASE_POLL_MS;
      let inFlight = false;

      const schedule = (ms) => {
        if (stopped) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(poll, ms);
      };

      const isHidden = () => typeof document !== 'undefined' && document.hidden;

      const poll = async () => {
        if (stopped || inFlight) return;
        if (isHidden()) {
          return;
        }
        inFlight = true;
        try {
          const result = await requestWithMeta(path, 'GET', undefined, { etag: lastEtag });
          delayMs = BASE_POLL_MS;
          if (result.etag) lastEtag = result.etag;
          if (!result.notModified && !stopped) {
            const current = JSON.stringify(result.data);
            if (previous !== undefined && previous !== current) callback({ type: 'refresh' });
            previous = current;
          }
        } catch {
          delayMs = Math.min(delayMs * 2, MAX_POLL_MS);
        } finally {
          inFlight = false;
        }
        if (!isHidden()) schedule(delayMs);
      };

      const onVisibilityChange = () => {
        if (stopped) return;
        if (isHidden()) {
          if (timer) {
            clearTimeout(timer);
            timer = null;
          }
        } else {
          delayMs = BASE_POLL_MS;
          poll();
        }
      };

      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      poll();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVisibilityChange);
        }
      };
    },
  };
};
export const studio = {
  appId,
  entities: new Proxy(/** @type {Record<string, ReturnType<typeof entity>>} */ ({}), { get: (_, name) => typeof name === 'string' ? entity(name) : undefined }),
  auth: {
    setToken,
    me: () => request(`${base}/entities/User/me`),
    updateMe: body => request(`${base}/entities/User/me`, 'PUT', body),
    loginViaEmailPassword: (email, password) => authenticate('login', { email, password }),
    register: async body => ({ data: await authenticate('register', body) }),
    verifyOtp: ({ email, otpCode }) => authenticate('verify-otp', { email, otp_code: otpCode }),
    resendOtp: email => authenticate('resend-otp', { email }),
    resetPasswordRequest: email => authenticate('reset-password-request', { email }),
    resetPassword: ({ resetToken, newPassword }) => authenticate('reset-password', { reset_token: resetToken, new_password: newPassword }),
    isAuthenticated: async () => { try { await request(`${base}/entities/User/me`); return true; } catch { return false; } },
    async logout() { try { await request('/api/apps/auth/logout', 'POST'); } finally { localStorage.removeItem(tokenKey); window.location.assign('/login'); } },
    redirectToLogin: () => window.location.assign('/login'),
  },
  users: { inviteUser: (user_email, role) => request(`${base}/runtime/users/invite-user`, 'POST', { user_email, role }) },
  vault: {
    logAccess: ({ entity_type, entity_id, action = 'view', field = '' }) =>
      request(`${base}/vault/access`, 'POST', { entity_type, entity_id, action, field }),
  },
  integrations: { Core: {
    UploadFile: ({ file }) => { const form = new FormData(); form.append('file', file); return request(`${base}/integration-endpoints/Core/UploadFile`, 'POST', form); },
    InvokeLLM: body => request(`${base}/integration-endpoints/Core/InvokeLLM`, 'POST', body),
  } },
};
