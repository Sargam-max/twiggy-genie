'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { ALLERGENS, DIETS, api, pretty } from '../../lib/api';

interface Guest { name: string; diet: string; allergens: string[] }

export default function Group() {
  const [token, setToken] = useState('');
  const [guest, setGuest] = useState<Guest | null>(null);
  const [view, setView] = useState<any>(null);
  const [error, setError] = useState('');
  const [find, setFind] = useState('');
  const [saving, setSaving] = useState(false);
  useEffect(() => setToken(new URLSearchParams(location.search).get('t') ?? ''), []);

  const run = async (path: string, body: unknown) => {
    setError('');
    setSaving(true);
    try { setView(await api(`/group/${token}/${path}`, 'POST', body)); return true; }
    catch (e: any) { setError(e.message); return false; }
    finally { setSaving(false); }
  };

  async function join(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const g = { name: String(f.get('name')), diet: String(f.get('diet')), allergens: f.getAll('allergens') as string[] };
    if (await run('view', g)) setGuest(g);
  }

  if (!guest) {
    return (
      <div className="guest">
        <h1>Join the group order</h1>
        <form className="card" onSubmit={join}>
          <label>Your name<input name="name" required maxLength={30} /></label>
          <label>Diet<select name="diet">{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>
          <fieldset><legend>I must avoid</legend>
            {ALLERGENS.map((a) => <label key={a} className="chip"><input type="checkbox" name="allergens" value={a} /><span>{pretty(a)}</span></label>)}
          </fieldset>
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="primary wide" disabled={saving || !token}>See the menu</button>
        </form>
      </div>
    );
  }

  const qty = (id: string) => view.my_items.find((i: any) => i.dish_id === id)?.quantity ?? 0;
  const set = (dish_id: string, quantity: number) => run('items', { guest, dish_id, quantity });
  const mine = view.my_items.reduce((s: number, i: any) => s + i.line_total, 0);
  const dishes = view.dishes.filter((d: any) => d.name.toLowerCase().includes(find.toLowerCase()));

  return (
    <div className="guest">
      <h1>{view.restaurant_name}</h1>
      <p className="muted">{view.host_name} places and pays for this order. {view.hidden_for_safety} dishes are hidden because of your diet or allergies.</p>
      <input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Search this menu" aria-label="Search this menu" />
      {error && <p className="error" role="alert">{error}</p>}
      <div className="card">
        {!dishes.length && <p className="muted">No dishes match. Try another word.</p>}
        {dishes.map((d: any) => (
          <div className="dish" key={d.id}>
            <span className={`mark ${d.veg_type}`} role="img" aria-label={d.veg_type} />
            <span>{d.name}<small> ₹{d.price}</small></span>
            <span className="stepper">
              {qty(d.id) > 0 && <><button disabled={saving} onClick={() => set(d.id, qty(d.id) - 1)} aria-label={`Remove one ${d.name}`}>−</button><span>{qty(d.id)}</span></>}
              <button disabled={saving} onClick={() => set(d.id, qty(d.id) + 1)} aria-label={`Add one ${d.name}`}>+</button>
            </span>
          </div>
        ))}
      </div>
      <p className="yours line total"><span>Your dishes</span><b>₹{mine}</b></p>
    </div>
  );
}
