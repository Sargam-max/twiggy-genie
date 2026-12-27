'use client';
import { useEffect, useRef, useState } from 'react';
import { api, streamChat } from '../lib/api';
import { canListen, listen, speak } from '../lib/voice';
import { PreviewCard, ToolTrace, type ToolStep } from './Cards';

interface Turn { role: 'user' | 'assistant' | 'status'; text: string; tools?: ToolStep[]; preview?: any; error?: string; retry?: string }
const EXAMPLES = [
  'Something spicy under ₹300 in 30 minutes',
  'A light lunch for two',
  'Kuch meetha bhejo, 200 ke andar',
  'Order my usual',
];

export default function Chat({ name, cartEdits, liveUpdate, onChange, onBusy }: {
  name: string; cartEdits: number; liveUpdate?: { id: string; text: string } | null; onChange: () => void; onBusy: (busy: boolean) => void;
}) {
  const [turns, setTurns] = useState<Turn[] | null>(null);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [hint, setHint] = useState<{ note: string; chips: string[] }>({ note: '', chips: [] });
  const [listening, setListening] = useState(false);
  const [voiceOut, setVoiceOut] = useState(false);
  const [lang, setLang] = useState('en-IN');
  const [micAvailable, setMicAvailable] = useState(false);
  const stopMic = useRef<() => void>(() => {});
  const request = useRef<AbortController | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setMicAvailable(canListen());
    api('/chat').then((r) => setTurns(r.transcript)).catch(() => setTurns([]));
    api('/suggestions').then(setHint).catch(() => {});
    return () => request.current?.abort();
  }, []);
  // Keep the newest message in view, unless the reader has scrolled up.
  useEffect(() => { if (follow.current) scroller.current?.scrollTo({ top: scroller.current.scrollHeight }); }, [turns]);
  // A cart edited by hand makes any preview on screen out of date.
  useEffect(() => { if (cartEdits) setTurns((t) => t && t.map((x) => ({ ...x, preview: undefined }))); }, [cartEdits]);
  // Push live order status updates from SSE directly into the chat thread.
  const seenUpdate = useRef<string | null>(null);
  useEffect(() => {
    if (!liveUpdate || seenUpdate.current === liveUpdate.id) return;
    seenUpdate.current = liveUpdate.id;
    setTurns((t) => (t ? [...t, { role: 'status', text: liveUpdate.text }] : t));
  }, [liveUpdate]);
  useEffect(() => {
    const el = box.current;
    if (el) { el.style.height = 'auto'; el.style.height = `${Math.min(el.scrollHeight, 130)}px`; }
  }, [input]);

  async function send(message: string, spoken = false) {
    if (!message.trim() || busy || !turns) return;
    setBusy(true);
    onBusy(true);
    setInput('');
    follow.current = true;
    const controller = new AbortController();
    request.current = controller;
    setTurns((t) => [...t!.map((x) => ({ ...x, preview: undefined, retry: undefined })), { role: 'user', text: message }, { role: 'assistant', text: '', tools: [] }]);
    const patch = (fn: (turn: Turn) => Turn) => setTurns((t) => [...t!.slice(0, -1), fn(t![t!.length - 1])]);
    let reply = '';
    try {
      await streamChat(message, (e) => {
        if (e.type === 'text') { reply += e.text; patch((t) => ({ ...t, text: t.text + e.text })); }
        if (e.type === 'tool') patch((t) => ({ ...t, tools: [...(t.tools ?? []), { id: e.id, name: e.name, args: e.args }] }));
        if (e.type === 'tool_result') patch((t) => ({ ...t, tools: t.tools?.map((s) => (s.id === e.id ? { ...s, ok: e.ok, result: e.result } : s)) }));
        if (e.type === 'preview') patch((t) => ({ ...t, preview: e.preview }));
        if (e.type === 'order') patch((t) => ({ ...t, preview: undefined }));
        if (e.type === 'cart' || e.type === 'order' || e.type === 'preview') onChange();
        if (e.type === 'error') patch((t) => ({ ...t, error: e.message, retry: message }));
      }, controller.signal);
      if ((voiceOut || spoken) && reply) speak(reply, lang);
    } catch (err: any) {
      const stopped = err.name === 'AbortError';
      patch((t) => ({ ...t, error: stopped ? 'Stopped. Nothing was ordered by this message unless the cart shows it.' : err.message, retry: message }));
    } finally {
      setBusy(false);
      onBusy(false);
      onChange();
      box.current?.focus();
    }
  }

  function toggleMic() {
    if (listening) return stopMic.current();
    setListening(true);
    let sent = false;
    try {
      stopMic.current = listen(lang, (text, final) => {
        setInput(text);
        // A spoken message is sent once; the order itself still needs a spoken or tapped "yes".
        if (final && !sent) { sent = true; void send(text, true); }
      }, () => setListening(false));
    } catch {
      setListening(false);
    }
  }

  async function reset() {
    if (!confirm('Start a new chat? This also empties your cart.')) return;
    try {
      await api('/chat', 'DELETE');
      setTurns([]);
      onChange();
    } catch (err: any) {
      setTurns((t) => [...(t ?? []), { role: 'assistant', text: '', error: err.message || 'Could not start a new chat.' }]);
    }
  }

  return (
    <section className="chat" aria-label="Chat with Genie">
      <div className="messages" ref={scroller} aria-live="polite"
        onScroll={(e) => { const el = e.currentTarget; follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }}>
        {turns && !turns.length && (
          <div className="empty">
            <h1>What should Genie get you, {name.split(' ')[0]}?</h1>
            <p className="muted">{hint.note}</p>
            <ul>
              {EXAMPLES.map((x) => <li key={x}><button onClick={() => send(x)}>{x}</button></li>)}
            </ul>
          </div>
        )}
        {turns?.map((t, i) => {
          const live = busy && i === turns.length - 1;
          if (t.role === 'status') {
            return (
              <div key={i} className="turn status" role="status">
                <div className="status-pill">{t.text}</div>
              </div>
            );
          }
          return (
            <div key={i} className={`turn ${t.role}`}>
              {!!t.tools?.length && <ToolTrace steps={t.tools} />}
              {t.text && <div className={`bubble ${t.role === 'user' ? 'mine' : ''}`}>{t.text}</div>}
              {live && !t.text && <div className="typing" role="status" aria-label="Genie is working"><i /><i /><i /></div>}
              {t.preview && <PreviewCard preview={t.preview} disabled={busy} onYes={() => send('yes')} onNo={() => send('no')} />}
              {t.error && (
                <div className="notice" role="alert">
                  <span>{t.error}</span>
                  {t.retry && <button className="ghost" disabled={busy} onClick={() => send(t.retry!)}>Try again</button>}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {!!turns?.length && (
        <div className="chips">
          {hint.chips.map((c) => <button key={c} className="ghost" disabled={busy} onClick={() => send(c)}>{c}</button>)}
        </div>
      )}
      <form className={`composer ${listening ? 'listening' : ''}`} onSubmit={(e) => { e.preventDefault(); void send(input); }}>
        {micAvailable && (
          <button type="button" className="mic" onClick={toggleMic} aria-label={listening ? 'Stop listening' : 'Speak your order'} aria-pressed={listening}>
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="9" y="3" width="6" height="12" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" />
            </svg>
          </button>
        )}
        <textarea ref={box} rows={1} value={input} maxLength={1000} aria-label="Message" autoFocus
          placeholder={listening ? 'Listening…' : 'Type in English or Hinglish'}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void send(input); } }} />
        {busy
          ? <button type="button" className="ghost" onClick={() => request.current?.abort()}>Stop</button>
          : <button type="submit" className="primary" disabled={!input.trim()}>Send</button>}
      </form>
      <div className="options">
        <label className="check"><input type="checkbox" checked={voiceOut} onChange={(e) => setVoiceOut(e.target.checked)} />Read replies aloud</label>
        <select value={lang} onChange={(e) => setLang(e.target.value)} aria-label="Voice language">
          <option value="en-IN">Voice: English (India)</option>
          <option value="hi-IN">Voice: Hindi</option>
        </select>
        <button type="button" className="link" onClick={reset} disabled={busy}>New chat</button>
      </div>
    </section>
  );
}
