export interface Profile {
  name: string; email: string; address: string; city: string; diet: string; allergens: string[]; budget: number | null;
}
export interface CartView {
  restaurant: { id: string; name: string } | null;
  items: { dish_id: string; name: string; quantity: number; unit_price: number; line_total: number; veg_type: string; spice_level: number }[];
  total: number; budget: number | null; eta_minutes: number | null; warnings: string[];
}
export interface Order {
  order_id: string; status: string; restaurant: { name: string }; items: { name: string; quantity: number }[];
  total: number; eta_minutes: number; can_cancel: boolean; delivery_address: string;
}
export const CITY_NAMES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
export const DIETS = [['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Everything']];
export const ALLERGENS = [['dairy', 'Dairy'], ['gluten', 'Gluten'], ['soy', 'Soy'], ['peanut', 'Peanut'], ['tree_nut', 'Tree nuts'], ['egg', 'Egg'], ['shellfish', 'Shellfish']];

/** Calls the Twiggy API. Throws an Error with the server's own message. */
export async function api<T = unknown>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const res = await fetch(path, { method, ...(data === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error?.message ?? 'Something went wrong. Please try again.');
  return json as T;
}
