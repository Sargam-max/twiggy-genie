'use client';
import { useCallback, useEffect, useState } from 'react';
import Auth from '../components/Auth';
import Chat from '../components/Chat';
import Profile from '../components/Profile';
import SidePanel from '../components/SidePanel';
import { api, pretty, type Order, type User } from '../lib/api';

export interface LiveUpdate { id: string; text: string }

export default function Home() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [editing, setEditing] = useState(false);
  const [version, setVersion] = useState(0);
  const [cartEdits, setCartEdits] = useState(0);
  const [busy, setBusy] = useState(false);
  const [liveUpdate, setLiveUpdate] = useState<LiveUpdate | null>(null);
  const refresh = useCallback(() => setVersion((v) => v + 1), []);
  const edited = useCallback(() => { setCartEdits((v) => v + 1); setVersion((v) => v + 1); }, []);
  const onOrderStatus = useCallback((o: Order) => {
    setLiveUpdate({
      id: `${o.order_id}:${o.status}:${Date.now()}`,
      text: `Order update · ${o.restaurant_name}: ${pretty(o.status)} (${o.order_id})`,
    });
  }, []);

  useEffect(() => { api('/me').then((r) => setUser(r.user)).catch(() => setUser(null)); }, []);

  if (user === undefined) return <div className="boot" role="status">Loading Genie…</div>;
  if (!user) return <Auth onDone={setUser} />;

  const logout = async () => { await api('/auth/logout', 'POST'); setUser(null); };
  return (
    <div className="shell">
      <header className="top">
        <b className="logo">Genie <span>by Twiggy</span></b>
        <button className="rules" onClick={() => setEditing(true)} title="Edit your profile">
          <span>{user.city}</span>
          <span>{pretty(user.diet)}</span>
          {!!user.allergens.length && <span className="avoid">Avoiding {user.allergens.map(pretty).join(', ').toLowerCase()}</span>}
        </button>
        <div className="row nowrap">
          <button className="on-dark" onClick={() => setEditing(true)}>Profile</button>
          <button className="on-dark" onClick={logout}>Log out</button>
        </div>
      </header>
      <main className="columns">
        <Chat name={user.name} cartEdits={cartEdits} liveUpdate={liveUpdate} onChange={refresh} onBusy={setBusy} />
        <SidePanel version={version} budget={user.budget} locked={busy} onEdit={edited} onOrderStatus={onOrderStatus} />
      </main>
      {editing && <Profile user={user} onClose={() => setEditing(false)} onSaved={(u) => { setUser(u); setEditing(false); edited(); }} />}
    </div>
  );
}
