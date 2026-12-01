import { tNow } from './i18n';

// The storefront talks to the shop's own program only, under the page's base path (`/shop/` now, `/` on a sub-domain): the address is built from
// the base the page was built with, so the same build logic works in both places.

const BASE = import.meta.env.BASE_URL; // always ends with a slash
const TOKEN_KEY = 'shop.token';

const store = (): Storage | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};
let memoryToken: string | null = null;
export const getToken = (): string | null => {
  try {
    return store()?.getItem(TOKEN_KEY) ?? memoryToken;
  } catch {
    return memoryToken;
  }
};
export function setToken(token: string | null): void {
  memoryToken = token;
  try {
    if (token) store()?.setItem(TOKEN_KEY, token);
    else store()?.removeItem(TOKEN_KEY);
  } catch {
    /* blocked: the token lives in memory for this visit */
  }
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type Problem = { code?: string; detail?: string; title?: string; [k: string]: unknown };

export async function api<T>(
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<T> {
  const h: Record<string, string> = { Accept: 'application/json', ...headers };
  const token = getToken();
  if (token) h.Authorization = `Bearer ${token}`;
  if (body !== undefined) h['Content-Type'] = 'application/json';
  let res: Response;
  try {
    res = await fetch(`${BASE}api/v1${path}`, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    throw new ApiError(0, 'UNREACHABLE', tNow('The shop could not be reached. Check your connection and try again.'));
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const p = (data ?? {}) as Problem;
    if (res.status === 401 && token && p.code === 'UNAUTHENTICATED') {
      setToken(null);
      window.dispatchEvent(new Event('shop-signed-out'));
    }
    throw new ApiError(res.status, p.code ?? 'ERROR', p.detail ?? p.title ?? `Error ${res.status}`, p);
  }
  return data as T;
}
export const get = <T>(path: string) => api<T>('GET', path);
export const post = <T>(path: string, body?: unknown, headers?: Record<string, string>) => api<T>('POST', path, body ?? {}, headers);

/** A refusal in the customer's language when the shop knows the code; otherwise the server's own words. */
export function problemText(e: unknown): string {
  if (!(e instanceof ApiError)) return tNow('Something went wrong. Please try again.');
  const known: Record<string, string> = {
    INVALID_CREDENTIALS: tNow('The phone number or the password is wrong.'),
    ACCOUNT_LOCKED: tNow('Too many wrong tries. Please wait a few minutes and try again.'),
    PHONE_TAKEN: tNow('This phone number already has an account. Sign in instead.'),
    NOT_ENOUGH_STOCK: tNow('Some items are no longer available in the quantity you asked for.'),
    BELOW_MINIMUM: tNow('Your order is below the smallest amount for this area.'),
    BRANCH_UNAVAILABLE: tNow('The shop that serves your area cannot take orders right now. Please try again in a little while.'),
    ZONE_UNKNOWN: tNow('We do not deliver to that area.'),
    SHOP_UNAVAILABLE: tNow('The shop cannot be reached right now. Please try again in a moment.'),
    ORDER_NOT_CANCELLABLE: tNow('This order can no longer be cancelled here. Please call the shop.'),
    PRODUCT_UNAVAILABLE: tNow('One of the items is no longer sold online.'),
    WHOLE_QUANTITY_ONLY: tNow('This item is sold by the piece: use a whole number.'),
    TOO_MANY_FAILED_DELIVERIES: tNow('We could not deliver your last orders, so please call the shop to place this one.'),
    CHALLENGE_FAILED: tNow('Please try again: the check that you are not a robot did not pass.'),
    TOO_MANY_OPEN_ORDERS: tNow(
      'You already have several orders on their way. Please wait for them before placing another, or call the shop.',
    ),
    QUANTITY_TOO_LARGE: tNow('That is more of one item than we can deliver in one order. Please call the shop.'),
    UNREACHABLE: tNow('The shop could not be reached. Check your connection and try again.'),
  };
  if (e.status === 429) return tNow('Too many tries. Please wait a moment and try again.');
  return known[e.code] ?? e.message;
}
