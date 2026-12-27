'use client';
import { useState, type FormEvent } from 'react';
import { api, type User } from '../lib/api';
import ProfileFields, { readProfile } from './ProfileFields';

export default function Auth({ onDone }: { onDone: (u: User) => void }) {
  const [signup, setSignup] = useState(true);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError('');
    setSending(true);
    const form = new FormData(e.currentTarget);
    try {
      const body = signup ? readProfile(form) : Object.fromEntries(form);
      onDone((await api(`/auth/${signup ? 'signup' : 'login'}`, 'POST', body)).user);
    } catch (err: any) {
      setError(err.message);
      setSending(false);
    }
  }

  return (
    <div className="split">
      <section className="pitch">
        <b className="logo">Genie <span>by Twiggy</span></b>
        <h1>Say what you're hungry for.</h1>
        <p>Genie finds it, checks it against your diet and allergies, and waits for your yes before ordering.</p>
        <div className="sample" aria-hidden="true">
          <div className="bubble mine">Something spicy under ₹300, no peanuts</div>
          <div className="ticket">
            <h3>Your order</h3>
            <p className="line"><span>1 × Masala Dosa</span><b>₹228</b></p>
            <p className="line total"><span>Total</span><b>₹228</b></p>
            <span className="stamp">Waiting for your yes</span>
          </div>
        </div>
      </section>
      <section className="enter">
        <form onSubmit={submit} className="card">
          <h2>{signup ? 'Create your account' : 'Welcome back'}</h2>
          <label>Email<input name="email" type="email" required autoComplete="email" /></label>
          <label>Password
            <input name="password" type="password" required minLength={8} placeholder={signup ? 'At least 8 characters' : ''} autoComplete={signup ? 'new-password' : 'current-password'} />
          </label>
          {signup && <ProfileFields />}
          {error && <p className="error" role="alert">{error}</p>}
          <button type="submit" className="primary wide" disabled={sending}>{sending ? 'One moment…' : signup ? 'Create account' : 'Log in'}</button>
          <button type="button" className="link" onClick={() => { setSignup(!signup); setError(''); }}>
            {signup ? 'I already have an account' : 'Create an account'}
          </button>
        </form>
      </section>
    </div>
  );
}
