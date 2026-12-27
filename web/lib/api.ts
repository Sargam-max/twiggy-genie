export interface User {
  id: string; email: string; name: string; diet: string; allergens: string[];
  budget: number; address: string; city: string;
}
export interface Item {
  dish_id: string; name: string; quantity: number; unit_price: number; line_total: number;
  veg_type: 'veg' | 'egg' | 'nonveg'; added_by: string | null;
}
export interface Cart { restaurant_name: string | null; items: Item[]; total: number; eta_minutes: number | null }
export interface Order { order_id: string; status: string; restaurant_name: string; total: number; eta_minutes: number; items: Item[] }

export const DIETS = [['veg', 'Vegetarian'], ['jain', 'Jain'], ['eggetarian', 'Eggetarian'], ['nonveg', 'Non-veg']] as const;
export const ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;

const LABELS: Record<string, string> = { nonveg: 'Non-veg', veg: 'Vegetarian', jain: 'Jain', eggetarian: 'Eggetarian', tree_nut: 'Tree nuts' };
export const pretty = (s: string) => LABELS[s] ?? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replaceAll('_', ' ');

export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error?.message ?? 'Request failed');
  return data as T;
}

/** POSTs a chat message and calls onEvent for each server-sent event. */
export async function streamChat(message: string, onEvent: (e: any) => void, signal?: AbortSignal) {
  const res = await fetch('/api/chat', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }), signal,
  });
  if (!res.ok || !res.body) throw new Error((await res.json().catch(() => ({}))).error?.message ?? 'Request failed');
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const chunks = buffer.split('\n\n');
    buffer = chunks.pop()!;
    for (const c of chunks) if (c.startsWith('data: ')) onEvent(JSON.parse(c.slice(6)));
  }
}
