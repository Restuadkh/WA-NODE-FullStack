const TOKEN_KEY = 'wa-manager-token';

export type AuthUser = {
  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
};

export function getToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setToken(token: string) {
  localStorage.setItem(TOKEN_KEY, token);
}

export function clearToken() {
  localStorage.removeItem(TOKEN_KEY);
}

export async function api<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getToken();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body && !(options.body instanceof FormData)) {
    headers.set('Content-Type', 'application/json');
  }
  if (token) headers.set('Authorization', `Bearer ${token}`);

  const res = await fetch(path, { ...options, headers });
  console.log('API Request:', path, options, 'Response:', res.status, res.statusText);
  if (!res.ok) {
    let message = `Request gagal (${res.status})`;
    let code = 'REQUEST_ERROR';
    let details: unknown = null;
    try {
      const data = await res.json();
      if (data?.error) {
        message = data.error.message || message;
        code = data.error.code || code;
        details = data.error.details || null;
      }
    } catch {
      // ignore
    }
    const err = new Error(message) as Error & { status: number; code: string; details: unknown };
    err.status = res.status;
    err.code = code;
    err.details = details;
    throw err;
  }

  return (await res.json()) as T;
}
