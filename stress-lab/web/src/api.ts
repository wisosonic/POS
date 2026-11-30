import type { Config, Issue, Load, RunDetail, RunSummary, Series, Setup } from './types';

// The lab's API (src/app.ts). Every call answers with data or throws an `ApiError` with the lab's own words.

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly issues: Issue[] = [],
    readonly code = '',
  ) {
    super(message);
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      method,
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError('The lab does not answer. Is it running?', 0);
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: unknown = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* plain text */
  }
  if (!res.ok) {
    const e = (json ?? {}) as { message?: string; issues?: Issue[]; error?: string };
    throw new ApiError(e.message ?? `The lab answered ${res.status}`, res.status, e.issues ?? [], e.error ?? '');
  }
  return (json ?? text) as T;
}

export const api = {
  setup: () => request<Setup>('GET', '/setup'),
  preview: (config: unknown) => request<{ config: Config; load: Load }>('POST', '/preview', { config }),
  runs: () => request<{ activeId: string | null; runs: RunSummary[] }>('GET', '/runs'),
  run: (id: string) => request<RunDetail>('GET', `/runs/${id}`),
  series: (id: string) => request<Series>('GET', `/runs/${id}/series`),
  start: (config: unknown) => request<{ id: string; config: Config }>('POST', '/runs', { config }),
  stop: (id: string) => request<{ stopping: boolean }>('POST', `/runs/${id}/stop`),
  remove: (id: string) => request<void>('DELETE', `/runs/${id}`),
  log: (id: string, program?: string) =>
    request<string>('GET', `/runs/${id}/log${program ? `?program=${encodeURIComponent(program)}` : ''}`),
};
