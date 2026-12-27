import type { ReactNode } from 'react';
import type { Item } from '../lib/api';

export interface ToolStep { id: string; name: string; args: unknown; ok?: boolean; result?: any }

const DOING: Record<string, string> = {
  search_restaurants: 'Searching restaurants', get_menu: 'Reading the menu', add_to_cart: 'Updating your cart',
  view_cart: 'Checking your cart', preview_order: 'Preparing your preview', place_order: 'Placing your order',
  track_order: 'Checking your order', cancel_order: 'Cancelling the order', get_profile: 'Looking at your past orders',
};

function outcome(s: ToolStep) {
  if (s.ok === undefined) return '';
  if (!s.ok) return s.result?.error?.message ?? 'did not work';
  const r = s.result;
  if (r.results) return `${r.results.length} found`;
  if (r.dishes) return `${r.dishes.length} dishes`;
  if (r.order_id) return String(r.status).toLowerCase();
  if (r.total !== undefined) return `₹${r.total}`;
  return 'done';
}

/** Every tool call in plain words; open one to see its name, input and output. */
export function ToolTrace({ steps }: { steps: ToolStep[] }) {
  return (
    <ol className="trace">
      {steps.map((s) => (
        <li key={s.id} className={s.ok === undefined ? 'running' : s.ok ? 'ok' : 'failed'}>
          <details>
            <summary>{DOING[s.name] ?? s.name} <span>{outcome(s)}</span></summary>
            <pre>{s.name + '\n' + JSON.stringify({ input: s.args, output: s.result }, null, 2)}</pre>
          </details>
        </li>
      ))}
    </ol>
  );
}

export function Items({ items, control }: { items: Item[]; control?: (i: Item) => ReactNode }) {
  return (
    <ul className="items">
      {items.map((i) => (
        <li key={i.dish_id + (i.added_by ?? '')}>
          <span className={`mark ${i.veg_type}`} role="img" aria-label={i.veg_type} />
          <span className="name">{control ? i.name : `${i.quantity} × ${i.name}`}{i.added_by && <small> added by {i.added_by}</small>}</span>
          <b>₹{i.line_total}</b>
          {control?.(i)}
        </li>
      ))}
    </ul>
  );
}

export function PreviewCard({ preview, disabled, onYes, onNo }: { preview: any; disabled: boolean; onYes: () => void; onNo: () => void }) {
  return (
    <div className="ticket preview">
      <h3>{preview.restaurant_name}</h3>
      <Items items={preview.items} />
      <p className="line total"><span>Total</span><b>₹{preview.total}</b></p>
      <p className="muted">About {preview.eta_minutes} minutes to {preview.delivery_address}</p>
      {preview.warnings.filter((w: string) => !w.includes('confirm_high')).map((w: string) => <p key={w} className="warn">{w}</p>)}
      {preview.requires_high_value_confirmation && <p className="warn">Above ₹2,000, so Genie will ask you twice.</p>}
      <div className="row">
        <button className="primary" onClick={onYes} disabled={disabled}>Yes, place order</button>
        <button className="ghost" onClick={onNo} disabled={disabled}>Not now</button>
      </div>
    </div>
  );
}
