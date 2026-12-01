import { getLang, tNow } from './i18n';

/** Keep a figure left to right inside an Arabic page (an isolation mark; digits stay Latin). */
export const ltr = (text: string): string => (getLang() === 'ar' ? `⁦${text}⁩` : text);
export const lbp = (n: number): string => ltr(`${n.toLocaleString('en-US')} L.L.`);
/** Thousandths as a quantity: 1500 → "1.5". */
export const qty = (milli: number): string => String(milli / 1000);

export function when(iso: string): string {
  const d = new Date(iso);
  return `${iso.slice(0, 10)} ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}

export const statusText = (status: string, cancelledBy: string | null = null): string => {
  if (status === 'placed') return tNow('Placed: waiting for the shop');
  if (status === 'accepted') return tNow('The shop has accepted your order');
  if (status === 'ready') return tNow('Your order is packed and ready to go');
  if (status === 'out_for_delivery') return tNow('Your order is on its way');
  if (status === 'delivered') return tNow('Delivered');
  if (status === 'failed') return tNow('We could not deliver your order');
  if (status === 'cancelled') return cancelledBy === 'shop' ? tNow('Cancelled by the shop') : tNow('Cancelled');
  return status;
};
