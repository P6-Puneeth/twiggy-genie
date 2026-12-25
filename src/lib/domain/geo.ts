/** Default delivery point per city: the centre of that city's restaurants. */
export const CITIES: Record<string, { lat: number; lng: number; area: string }> = {
  Bengaluru: { lat: 12.968, lng: 77.587, area: 'City Centre' },
  Mumbai: { lat: 19.059, lng: 72.8782, area: 'City Centre' },
  Delhi: { lat: 28.6225, lng: 77.2146, area: 'City Centre' },
  Hyderabad: { lat: 17.3892, lng: 78.4804, area: 'City Centre' },
  Chennai: { lat: 13.0689, lng: 80.2747, area: 'City Centre' },
  Pune: { lat: 18.5116, lng: 73.8745, area: 'City Centre' },
};

const ALIASES: Record<string, string> = {
  bangalore: 'Bengaluru', bengaluru: 'Bengaluru', bombay: 'Mumbai', mumbai: 'Mumbai',
  delhi: 'Delhi', 'new delhi': 'Delhi', hyderabad: 'Hyderabad', madras: 'Chennai',
  chennai: 'Chennai', poona: 'Pune', pune: 'Pune',
};
export const parseCity = (s: string): string | null => ALIASES[s.trim().toLowerCase()] ?? null;

type Point = { lat: number; lng: number };

export function distanceKm(a: Point, b: Point): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const h =
    Math.sin(rad(b.lat - a.lat) / 2) ** 2 +
    Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lng - a.lng) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

const ROAD_FACTOR = 1.3; // roads are about 30% longer than a straight line
const RIDER_KMPH = 24; // average two-wheeler speed in Indian city traffic

/** ETA = prep_minutes + travelMinutes(restaurant, address). */
export function travelMinutes(from: Point, to: Point): number {
  return Math.max(1, Math.ceil(((distanceKm(from, to) * ROAD_FACTOR) / RIDER_KMPH) * 60));
}
