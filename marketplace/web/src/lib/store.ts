import { useSyncExternalStore } from 'react';

// What this browser remembers between visits (kept in localStorage when it is allowed, in memory when it is not): the delivery area, the cart and
// who is signed in. Nothing here is trusted by the server: the order is priced from HQ's catalog, never from a figure the cart holds.

export type Zone = { id: number; name: string; feeLbp: number; minOrderLbp: number };
export type CartLine = {
  productId: number;
  name: string;
  /** What the shop showed when it was added, in whole LBP, only for the estimate on screen. */
  priceLbp: number;
  unit: string | null;
  fractional: boolean;
  qtyMilli: number;
  /** What the shop could supply when it was added: the most a customer can ask for. */
  maxMilli: number;
  image: string | null;
};
export type Customer = { id: number; name: string; phone: string };

type State = { zone: Zone | null; cart: CartLine[]; customer: Customer | null };

const KEY = 'shop.state';
const read = (): State => {
  try {
    const raw = window.localStorage.getItem(KEY);
    if (raw) {
      const s = JSON.parse(raw) as Partial<State>;
      return { zone: s.zone ?? null, cart: Array.isArray(s.cart) ? s.cart : [], customer: s.customer ?? null };
    }
  } catch {
    /* blocked or damaged: start empty */
  }
  return { zone: null, cart: [], customer: null };
};

let state: State = read();
const listeners = new Set<() => void>();
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
function set(next: State): void {
  state = next;
  try {
    window.localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* the state still holds for this visit */
  }
  for (const fn of [...listeners]) fn();
}
const snapshot = () => state;
export const useStore = (): State => useSyncExternalStore(subscribe, snapshot, snapshot);

export const setZone = (zone: Zone | null) => set({ ...state, zone });
export const setCustomer = (customer: Customer | null) => set({ ...state, customer });
export const clearCart = () => set({ ...state, cart: [] });

/** A product's step: whole pieces, or half a kilo for things sold by weight. */
export const stepOf = (l: { fractional: boolean }) => (l.fractional ? 500 : 1000);

export function addToCart(line: Omit<CartLine, 'qtyMilli'>): void {
  const have = state.cart.find((l) => l.productId === line.productId);
  const step = stepOf(line);
  if (have) return setQty(line.productId, have.qtyMilli + step, line.maxMilli);
  if (line.maxMilli < step && line.maxMilli <= 0) return;
  set({ ...state, cart: [...state.cart, { ...line, qtyMilli: Math.min(step, line.maxMilli) }] });
}

/** Set a quantity (never above what the shop can supply; zero or less removes the line). */
export function setQty(productId: number, qtyMilli: number, maxMilli?: number): void {
  set({
    ...state,
    cart: state.cart.flatMap((l) => {
      if (l.productId !== productId) return [l];
      const max = maxMilli ?? l.maxMilli;
      const q = Math.min(qtyMilli, max);
      return q <= 0 ? [] : [{ ...l, qtyMilli: q, maxMilli: max }];
    }),
  });
}

export const cartCount = (cart: CartLine[]): number => cart.length;
/** Estimated goods total in whole LBP (the shop works out the real one). */
export const estimate = (cart: CartLine[]): number => cart.reduce((sum, l) => sum + Math.round((l.priceLbp * l.qtyMilli) / 1000), 0);
