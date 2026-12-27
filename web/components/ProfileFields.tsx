'use client';
import { useEffect, useState } from 'react';
import { ALLERGENS, DIETS, api, pretty, type User } from '../lib/api';

export default function ProfileFields({ initial }: { initial?: User }) {
  const [cities, setCities] = useState<string[]>([]);
  useEffect(() => {
    api<{ city: string }[]>('/cities')
      .then((c) => setCities(c.map((x) => x.city)))
      .catch(() => setCities([]));
  }, []);
  return (
    <>
      <label>Name<input name="name" required defaultValue={initial?.name} /></label>
      <div className="row">
        <label>City
          <select name="city" key={cities.length} defaultValue={initial?.city} required>
            {!cities.length && <option value="">Loading…</option>}
            {cities.map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
        </label>
        <label>Diet
          <select name="diet" defaultValue={initial?.diet ?? 'veg'}>{DIETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>
        </label>
        <label>Budget (₹)<input name="budget" type="number" min={50} defaultValue={initial?.budget ?? 500} /></label>
      </div>
      <label>Delivery address<input name="address" defaultValue={initial?.address} placeholder="Flat, street, area" /></label>
      <fieldset>
        <legend>I must avoid</legend>
        {ALLERGENS.map((a) => (
          <label key={a} className="chip">
            <input type="checkbox" name="allergens" value={a} defaultChecked={initial?.allergens.includes(a)} />
            <span>{pretty(a)}</span>
          </label>
        ))}
      </fieldset>
    </>
  );
}

export function readProfile(form: FormData) {
  return { ...Object.fromEntries(form), budget: Number(form.get('budget')), allergens: form.getAll('allergens') };
}
