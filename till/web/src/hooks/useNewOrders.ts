import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { get } from '../lib/api';

/**
 * How many online orders are waiting to be accepted (docs/22 §9). Only a manager or an admin asks. The screens refresh it when HQ sends a new order (the ping's
 * `orders` topic) and every half minute anyway; the number is also put in the browser tab's title, so a manager working elsewhere sees it.
 */
export function useNewOrders(enabled: boolean, setTitle = false): number {
  const q = useQuery({
    queryKey: ['online-orders', 'new-count'],
    enabled,
    retry: false,
    refetchInterval: 30_000,
    queryFn: () => get<{ counts: Record<string, number> }>('/online-orders?state=new&limit=1').then((r) => r.counts.new ?? 0),
  });
  const n = enabled ? (q.data ?? 0) : 0;
  useEffect(() => {
    if (!setTitle) return;
    const base = document.title.replace(/^\(\d+\)\s*/, '');
    document.title = n > 0 ? `(${n}) ${base}` : base;
  }, [n, setTitle]);
  return n;
}
