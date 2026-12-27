import { config } from '../config.ts';

export function distanceKm(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(bLat - aLat) / 2) ** 2 +
    Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(rad(bLng - aLng) / 2) ** 2;
  return 12742 * Math.asin(Math.sqrt(h));
}

/** City traffic at about 20 km/h. */
export const travelMinutes = (km: number) => Math.ceil(km * 3);
export const etaMinutes = (prep: number, km: number) => prep + travelMinutes(km);

export function withinHours(hours: string, now = new Date()): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const mins = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const [open, close] = hours.split('-').map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)));
  return open < close ? mins >= open && mins < close : mins >= open || mins < close;
}

export const isAcceptingOrders = (r: { is_open: boolean; open_hours: string }) =>
  r.is_open && (!config.enforceOpenHours || withinHours(r.open_hours));
