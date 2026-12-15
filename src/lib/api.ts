let playerToken: string | null = null;
let adminToken: string | null = null;

export function setPlayerToken(token: string | null) {
  playerToken = token;
}

export function getPlayerToken(): string | null {
  return playerToken;
}

export function setAdminToken(token: string | null) {
  adminToken = token;
}

export function getAdminToken(): string | null {
  return adminToken;
}

export async function apiRequest<T>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    authType?: 'player' | 'admin' | 'none';
  } = {}
): Promise<T> {
  const { method = 'GET', body, authType = 'player' } = options;
  const headers: Record<string, string> = {};
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  if (authType === 'player' && playerToken) {
    headers.Authorization = `Bearer ${playerToken}`;
  } else if (authType === 'admin' && adminToken) {
    headers.Authorization = `Bearer ${adminToken}`;
  }

  const res = await fetch(path, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errMsg = (data && typeof data.error === 'string' && data.error) || `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}
