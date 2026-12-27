'use client';
import { useCallback, useEffect, useState } from 'react';
import { api, pretty, type Cart, type Item, type Order } from '../lib/api';
import { Items } from './Cards';

const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export default function SidePanel({ version, budget, locked, onEdit, onOrderStatus }: {
  version: number; budget: number; locked: boolean; onEdit: () => void; onOrderStatus?: (o: Order) => void;
}) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [link, setLink] = useState('');
  const [copied, setCopied] = useState(false);
  const [news, setNews] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [open, setOpen] = useState(false);

  const load = useCallback(() => {
    api<Cart>('/cart').then(setCart).catch(() => {});
    api('/orders').then((r) => setOrders(r.orders.slice(0, 3))).catch(() => {});
  }, []);
  useEffect(load, [load, version]);
  useEffect(() => { if (cart && !cart.items.length) setLink(''); }, [cart]);
  // Friends' additions arrive from other browsers, so poll while a group link is out.
  useEffect(() => {
    if (!link) return;
    const t = setInterval(load, 4000);
    return () => clearInterval(t);
  }, [link, load]);
  useEffect(() => {
    const stream = new EventSource('/api/orders/stream');
    stream.onmessage = (e) => {
      const o: Order = JSON.parse(e.data);
      setNews(`${o.restaurant_name}: ${pretty(o.status).toLowerCase()}`);
      onOrderStatus?.(o);
      load();
    };
    return () => stream.close();
  }, [load, onOrderStatus]);
  useEffect(() => {
    if (!news) return;
    const t = setTimeout(() => setNews(''), 6000);
    return () => clearTimeout(t);
  }, [news]);

  const act = async (fn: () => Promise<unknown>) => {
    setError('');
    setSaving(true);
    try { await fn(); onEdit(); } catch (e: any) { setError(e.message); } finally { setSaving(false); }
  };
  const setQuantity = (i: Item, quantity: number) => act(() => api('/cart/items', 'POST', { dish_id: i.dish_id, quantity, mode: 'set' }));
  const copy = async (url: string) => {
    try { await navigator.clipboard.writeText(url); setCopied(true); } catch { setCopied(false); }
  };
  const share = async () => {
    setError('');
    try {
      const { token } = await api('/group', 'POST', {});
      const url = `${location.origin}/group?t=${token}`;
      setLink(url);
      await copy(url);
    } catch (e: any) { setError(e.message); }
  };

  const off = locked || saving;
  const count = cart?.items.reduce((n, i) => n + i.quantity, 0) ?? 0;
  const over = !!cart && cart.total > budget;
  const active = orders.find((o) => !['DELIVERED', 'CANCELLED'].includes(o.status));

  return (
    <>
      {news && <div className="toast" role="status">{news}</div>}
      <button className="cartbar" onClick={() => setOpen(!open)} aria-expanded={open}>
        <span>{open ? 'Close' : count ? `${count} in cart` : active ? 'Track your order' : 'Cart is empty'}</span>
        {!open && !!cart?.total && <b>₹{cart.total}</b>}
      </button>
      <aside className={open ? 'open' : ''} aria-label="Cart and orders">
        <div className="card">
          <h2>Cart</h2>
          {cart?.items.length ? (
            <>
              <p className="muted">{cart.restaurant_name}, about {cart.eta_minutes} minutes</p>
              <Items items={cart.items} control={(i) => i.added_by
                ? <span className="stepper muted">{i.quantity}</span>
                : (
                  <span className="stepper">
                    <button onClick={() => setQuantity(i, i.quantity - 1)} disabled={off} aria-label={`Remove one ${i.name}`}>−</button>
                    <span>{i.quantity}</span>
                    <button onClick={() => setQuantity(i, i.quantity + 1)} disabled={off} aria-label={`Add one ${i.name}`}>+</button>
                  </span>
                )} />
              <p className="line total"><span>Total</span><b>₹{cart.total}</b></p>
              <div className={`meter ${over ? 'over' : ''}`}><i style={{ width: `${Math.min(100, (cart.total / budget) * 100)}%` }} /></div>
              <p className="muted small">{over ? `₹${cart.total - budget} above your usual ₹${budget}` : `₹${budget - cart.total} left of your usual ₹${budget}`}</p>
              <div className="row between">
                <button className="ghost" onClick={share} disabled={off}>Order with friends</button>
                <button className="link" disabled={off} onClick={() => act(() => api('/cart', 'DELETE'))}>Empty cart</button>
              </div>
              {link && (
                <div className="share">
                  <p>Friends add their own dishes with this link. It works for one hour.</p>
                  <div className="row nowrap">
                    <input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Group order link" />
                    <button className="ghost" onClick={() => copy(link)}>{copied ? 'Copied' : 'Copy'}</button>
                  </div>
                </div>
              )}
            </>
          ) : <p className="muted">Tell Genie what you want and it shows up here.</p>}
          {error && <p className="error" role="alert">{error}</p>}
        </div>

        {orders.map((o) => {
          const at = STEPS.indexOf(o.status);
          const done = o.status === 'DELIVERED' || o.status === 'CANCELLED';
          return (
            <div className={`card order ${done ? 'past' : ''}`} key={o.order_id}>
              <h3>{o.restaurant_name}</h3>
              <p className="muted">₹{o.total}{done ? `, ${o.status.toLowerCase()}` : `, about ${o.eta_minutes} minutes`}</p>
              {!done && (
                <ol className="steps">
                  {STEPS.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>{pretty(s)}</li>)}
                </ol>
              )}
              {['PLACED', 'ACCEPTED'].includes(o.status) && (
                <button className="link" disabled={off} onClick={() => confirm('Cancel this order?') && act(() => api(`/orders/${o.order_id}/cancel`, 'POST'))}>Cancel order</button>
              )}
            </div>
          );
        })}
      </aside>
    </>
  );
}
