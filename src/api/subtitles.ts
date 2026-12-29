import { ApiClient } from './client';
import { SubtitleTrack } from '../types/kadr';

export interface SubtitleBrowseDirectory {
  name: string;
  path: string;
}

export interface SubtitleBrowseFile {
  name: string;
  path: string;
  format: string;
  size_bytes: number;
}

export interface SubtitleBrowseResponse {
  current_path: string;
  parent_path: string | null;
  can_go_up: boolean;
  directories: SubtitleBrowseDirectory[];
  files: SubtitleBrowseFile[];
}

export async function fetchItemSubtitles(
  client: ApiClient,
  itemId: number
): Promise<SubtitleTrack[]> {
  return client.fetch<SubtitleTrack[]>(`/api/v1/items/${itemId}/subtitles`);
}

export async function browseItemSubtitleFiles(
  client: ApiClient,
  itemId: number | string,
  path?: string
): Promise<SubtitleBrowseResponse> {
  const qs = path !== undefined ? `?path=${encodeURIComponent(path)}` : '';
  const res = await client.fetch<Partial<SubtitleBrowseResponse> | undefined>(
    `/api/v1/items/${encodeURIComponent(String(itemId))}/subtitles/browse${qs}`
  );
  return {
    current_path: typeof res?.current_path === 'string' ? res.current_path : '',
    parent_path: typeof res?.parent_path === 'string' ? res.parent_path : null,
    can_go_up: Boolean(res?.can_go_up),
    directories: Array.isArray(res?.directories) ? res.directories : [],
    files: Array.isArray(res?.files) ? res.files : [],
  };
}

export async function attachSubtitleFile(
  client: ApiClient,
  itemId: number | string,
  path: string,
  options?: { language?: string; title?: string; is_forced?: boolean }
): Promise<SubtitleTrack> {
  return client.fetch<SubtitleTrack>(
    `/api/v1/items/${encodeURIComponent(String(itemId))}/subtitles/attach`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path,
        ...(options?.language ? { language: options.language } : {}),
        ...(options?.title ? { title: options.title } : {}),
        ...(options?.is_forced !== undefined ? { is_forced: options.is_forced } : {}),
      }),
    }
  );
}

export async function deleteSubtitleTrack(
  client: ApiClient,
  subtitleId: number | string
): Promise<void> {
  await client.fetch<void>(`/api/v1/subtitles/${encodeURIComponent(String(subtitleId))}`, {
    method: 'DELETE',
  });
}
