// Every branded poster gets its link from here. The design is never an input,
// so changing a name, logo, colour or text cannot change where a code leads.
const base = (appOrigin: string, restaurantSlug: string) =>
  `${appOrigin.replace(/\/$/, '')}/r/${encodeURIComponent(restaurantSlug)}`;

export const restaurantQrUrl = base;
export function tableQrUrl(appOrigin: string, restaurantSlug: string, qrToken: string): string {
  return `${base(appOrigin, restaurantSlug)}/table/${encodeURIComponent(qrToken)}`;
}
