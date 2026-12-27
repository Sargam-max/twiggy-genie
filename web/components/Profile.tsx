'use client';
import { useState, type FormEvent } from 'react';
import { api, type User } from '../lib/api';
import Modal from './Modal';
import ProfileFields, { readProfile } from './ProfileFields';

export default function Profile({ user, onSaved, onClose }: { user: User; onSaved: (u: User) => void; onClose: () => void }) {
  const [error, setError] = useState('');
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    try { onSaved((await api('/me', 'PUT', readProfile(new FormData(e.currentTarget)))).user); }
    catch (err: any) { setError(err.message); }
  }

  return (
    <Modal onClose={onClose}>
      <form onSubmit={submit} className="card">
        <h2>Your profile</h2>
        <ProfileFields initial={user} />
        {error && <p className="error">{error}</p>}
        <div className="row"><button type="submit" className="primary">Save changes</button><button type="button" className="ghost" onClick={onClose}>Close</button></div>
        <hr />
        <h3>Use Twiggy from Claude, Cursor or MCP Inspector</h3>
        <p className="muted">Connect to <code>{typeof window !== 'undefined' && window.location.origin}/mcp</code> with a bearer token.</p>
        {token ? (
          <>
            <code className="token">{token}</code>
            <button type="button" className="ghost" onClick={async () => {
              try { await navigator.clipboard.writeText(token); setCopied(true); }
              catch { setCopied(false); setError('Could not copy automatically. Please select and copy the token.'); }
            }}>{copied ? 'Copied' : 'Copy token'}</button>
          </>
        )
          : <button type="button" className="ghost" onClick={async () => {
            setError('');
            try { setToken((await api('/tokens', 'POST')).token); }
            catch (err: any) { setError(err.message); }
          }}>Create MCP token</button>}
      </form>
    </Modal>
  );
}
