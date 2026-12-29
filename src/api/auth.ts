import { ProfileCard, AuthResult } from '../types/kadr';
import type { ApiClient } from './client';

export interface UpdateMyProfilePayload {
  username?: string;
  avatar_color?: string | null;
  current_pin?: string;
  new_pin?: string;
  clear_pin?: boolean;
}

export interface UpdateMyProfileResponse {
  profile: ProfileCard;
  token: string;
  user: {
    id: string;
    username: string;
    role: 'admin' | 'user';
  };
}

export async function updateMyProfile(
  client: ApiClient,
  payload: UpdateMyProfilePayload
): Promise<UpdateMyProfileResponse> {
  const res = await client.fetch<UpdateMyProfileResponse>('/api/v1/users/me', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (res?.token) {
    client.setToken(res.token);
  }
  return res;
}

export async function listProfiles(serverUrl: string): Promise<ProfileCard[]> {
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/api/v1/users/profiles`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) {
    throw new Error(`Failed to load profiles (${res.status})`);
  }
  return res.json();
}

export async function authenticatePin(serverUrl: string, userId: string, pin: string): Promise<AuthResult> {
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  try {
    const res = await fetch(`${cleanUrl}/api/v1/auth/pin`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ user_id: userId, pin }),
    });

    if (res.status === 429) {
      const data = await res.json().catch(() => ({}));
      const retryAfter = Number(res.headers.get('Retry-After')) || data.retry_after_seconds || 30;
      return { success: false, lockedOut: true, retryAfterSecs: retryAfter, error: 'Too many attempts. Locked out.' };
    }

    if (!res.ok) {
      const data = await res.json().catch(() => ({ error: 'Invalid PIN' }));
      return { success: false, error: data.error || 'Invalid PIN' };
    }

    const data = await res.json();
    return { success: true, data };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Network error';
    return { success: false, error: msg };
  }
}
