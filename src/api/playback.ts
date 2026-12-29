import { ApiClient } from './client';
import { PlaybackSession } from '../types/kadr';

export interface PlaybackErrorReport {
  severity: 'error' | 'warning';
  client_name?: string;
  driver?: string;
  media_item_id?: number;
  media_title?: string;
  session_id?: string | null;
  hls_session_id?: string | null;
  stage: 'start' | 'seek' | 'midstream';
  delivery_mode: 'direct' | 'hls';
  position_seconds?: number;
  target_seconds?: number;
  error_code: string;
  message: string;
  details?: string;
}

export function sanitizeDiagnosticText(input: string): string {
  return input.replace(/((?:unlock_)?tokens?|unlocked)=([^&\s"'|]+)/gi, '$1=[REDACTED]');
}

export async function reportPlaybackError(
  serverUrl: string,
  token: string,
  report: PlaybackErrorReport,
  unlockTokens?: string[]
): Promise<void> {
  if (!serverUrl || !token || typeof fetch !== 'function') return;
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const sanitized: PlaybackErrorReport = {
    ...report,
    message: sanitizeDiagnosticText(report.message),
    details: report.details ? sanitizeDiagnosticText(report.details) : undefined,
  };
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (unlockTokens && unlockTokens.length > 0) {
    headers['X-Kadr-Unlocked'] = unlockTokens.join(',');
    headers['X-Library-Unlock-Token'] = unlockTokens[0];
  }
  try {
    await fetch(`${cleanUrl}/api/v1/playback/errors`, {
      method: 'POST',
      headers,
      body: JSON.stringify(sanitized),
    }).catch(() => {});
  } catch {
    // Never interrupt TV playback or UI recovery on telemetry error
  }
}

export async function reportPlaybackProgress(
  serverUrl: string,
  token: string,
  itemId: number | string,
  positionMs: number,
  isPaused: boolean,
  unlockTokens?: string[]
): Promise<void> {
  const cleanUrl = serverUrl.replace(/\/+$/, '');
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${token}`,
  };
  if (unlockTokens && unlockTokens.length > 0) {
    headers['X-Kadr-Unlocked'] = unlockTokens.join(',');
    headers['X-Library-Unlock-Token'] = unlockTokens[0];
  }
  await fetch(`${cleanUrl}/api/v1/playback/progress`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      item_id: itemId,
      position_ms: positionMs,
      is_paused: isPaused,
    }),
  }).catch(() => {});
}

export async function startPlaybackSession(
  client: ApiClient,
  mediaItemId: number
): Promise<PlaybackSession> {
  return client.fetch<PlaybackSession>('/api/v1/playback/sessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ media_item_id: mediaItemId }),
  });
}

export async function reportSessionProgress(
  client: ApiClient,
  sessionId: string,
  positionSeconds: number
): Promise<void> {
  await client.fetch<void>(`/api/v1/playback/${encodeURIComponent(sessionId)}/progress`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ position_seconds: positionSeconds }),
  });
}

export async function endPlaybackSession(
  client: ApiClient,
  sessionId: string
): Promise<void> {
  await client.fetch<void>(`/api/v1/playback/sessions/${encodeURIComponent(sessionId)}`, {
    method: 'DELETE',
  });
}

export async function setItemWatchState(
  client: ApiClient,
  itemId: number | string,
  watched: boolean
): Promise<void> {
  await client.fetch<unknown>(`/api/v1/playback/states/${encodeURIComponent(String(itemId))}`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ watched }),
  });
}

export async function setBatchWatchState(
  client: ApiClient,
  itemIds: Array<number | string>,
  watched: boolean
): Promise<{ updated: number; watched: boolean }> {
  const numericIds = itemIds
    .map((id) => (typeof id === 'number' ? id : parseInt(String(id), 10)))
    .filter((id) => Number.isFinite(id));
  return client.fetch<{ updated: number; watched: boolean }>('/api/v1/playback/states', {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ item_ids: numericIds, watched }),
  });
}
