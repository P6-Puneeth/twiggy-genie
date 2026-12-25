'use client';
import { useChat } from '@ai-sdk/react';
import { DefaultChatTransport } from 'ai/ui';
import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { GenieMessage } from '@/lib/genie/agent';
import { api, type CartView, type Order, type Profile } from './api';
import { ConnectDialog, ProfileDialog } from './dialogs';
import { OrderStatus, Ticket } from './ticket';
import { ToolTrace } from './tool-trace';
import { useVoice } from './use-voice';

interface Suggestions { greeting: string; usual: { name: string; restaurant: string } | null; ideas: string[] }
const UPDATE: Record<string, (o: Order) => string> = {
  ACCEPTED: (o) => `${o.restaurant.name} accepted your order.`,
  PREPARING: (o) => `${o.restaurant.name} is cooking your food. It can no longer be cancelled.`,
  OUT_FOR_DELIVERY: () => 'Your food is on the way.',
  DELIVERED: () => 'Delivered. Enjoy your meal!',
  CANCELLED: () => 'Your order is cancelled.',
};

const toolParts = (m?: GenieMessage) => ((m?.parts ?? []) as any[]).filter((p) => p.type.startsWith('tool-'));
const textOf = (m?: GenieMessage) => (m?.parts ?? []).map((p) => (p.type === 'text' ? p.text : '')).join('').replaceAll('**', '').trim();
const metricsOf = (m: GenieMessage) => (m.parts as any[]).find((p) => p.type === 'data-metrics')?.data;

export function Genie({ profile, onProfile, onOut }: { profile: Profile; onProfile: (p: Profile) => void; onOut: () => void }) {
  const [input, setInput] = useState('');
  const [cart, setCart] = useState<CartView | null>(null);
  const [suggestions, setSuggestions] = useState<Suggestions | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [updates, setUpdates] = useState<{ after: number; text: string }[]>([]); // tracking news, placed after the message that was last then
  const [dialog, setDialog] = useState<'profile' | 'connect' | null>(null);
  const [notice, setNotice] = useState('');
  const end = useRef<HTMLDivElement>(null);
  const sayRef = useRef<(t: string) => void>(() => {});

  const transport = useMemo(() => new DefaultChatTransport<GenieMessage>({
    api: '/api/chat',
    prepareSendMessagesRequest: ({ messages }) => ({ body: { id: messages.at(-1)!.id, text: textOf(messages.at(-1)) } }),
  }), []);
  const { messages, setMessages, sendMessage, status, error } = useChat<GenieMessage>({ transport, onFinish: ({ message }) => sayRef.current(textOf(message)) });
  const busy = status === 'submitted' || status === 'streaming';
  const count = useRef(0);
  count.current = messages.length;

  const refreshCart = useCallback(() => api<CartView>('/api/cart').then(setCart, () => {}), []);
  const send = (text: string) => { if (text.trim() && !busy) { setNotice(''); void sendMessage({ text: text.trim() }); setInput(''); } };
  const voice = useVoice(send);
  sayRef.current = voice.say;

  useEffect(() => {
    void api<{ messages: GenieMessage[] }>('/api/chat').then((r) => setMessages(r.messages), () => {});
    void api<Suggestions>('/api/suggestions').then(setSuggestions, () => {});
  }, [setMessages]);

  // The cart follows every finished tool call, while Genie is still talking.
  const finished = messages.reduce((n, m) => n + toolParts(m).filter((p) => p.output).length, 0);
  useEffect(() => { void refreshCart(); }, [finished, refreshCart, profile]);

  // Live tracking of the newest order.
  const orderId = messages.flatMap(toolParts).findLast((p) => p.type === 'tool-place_order' && p.output?.order_id)?.output.order_id as string | undefined;
  useEffect(() => {
    setOrder(null);
    if (!orderId) return;
    let seen = '';
    const source = new EventSource(`/api/orders/${orderId}/stream`);
    source.onmessage = (e) => {
      const next = JSON.parse(e.data) as Order;
      if (seen && next.status !== seen && UPDATE[next.status]) setUpdates((u) => [...u, { after: count.current, text: UPDATE[next.status](next) }]);
      seen = next.status;
      setOrder(next);
      if (next.status === 'DELIVERED' || next.status === 'CANCELLED') source.close();
    };
    return () => source.close();
  }, [orderId]);

  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [messages, updates, status, cart, order?.status]);

  const act = (p: Promise<unknown>) => p.catch((e) => setNotice(e.message)).finally(refreshCart);
  async function newChat() {
    await act(api('/api/chat', 'DELETE'));
    setMessages([]); setUpdates([]);
    void api<Suggestions>('/api/suggestions').then(setSuggestions, () => {});
  }

  const last = messages.at(-1);
  const lastTool = last?.role === 'assistant' ? toolParts(last).at(-1) : undefined;
  const waitingForYes = !busy && ((lastTool?.type === 'tool-preview_order' && lastTool.output?.confirmation_id) || lastTool?.output?.error?.code === 'SECOND_CONFIRMATION_REQUIRED');

  return (
    <div className="app">
      <header className="bar">
        <p className="wordmark">twiggy</p>
        <button className="who" onClick={() => setDialog('profile')} title="Edit address and food rules">
          <strong>{profile.address}</strong>
          <span>{[profile.diet === 'nonveg' ? 'eats everything' : profile.diet, profile.allergens.length ? `no ${profile.allergens.join(', ').replaceAll('_', ' ')}` : '', profile.budget ? `₹${profile.budget} budget` : ''].filter(Boolean).join(', ')}</span>
        </button>
        <nav>
          <button className="link" onClick={newChat} disabled={busy}>New chat</button>
          <button className="link" onClick={() => setDialog('connect')}>Connect</button>
          <button className="link" onClick={() => api('/api/auth/logout', 'POST').then(onOut)}>Log out</button>
        </nav>
      </header>

      <main className="chat">
        <div className="log" role="log" aria-live="polite">
          {!messages.length && suggestions && (
            <section className="opening">
              <h1>{suggestions.greeting}, {profile.name.split(' ')[0]}. What are you craving?</h1>
              <div className="chips">
                {suggestions.usual && <button onClick={() => send('My usual please')}>Your usual: {suggestions.usual.name}</button>}
                {suggestions.ideas.map((s) => <button key={s} onClick={() => send(s)}>{s}</button>)}
              </div>
            </section>
          )}
          {messages.map((m, i) => {
            const metrics = metricsOf(m);
            return (
              <Fragment key={m.id}>
                <article className={m.role}>
                  <ToolTrace parts={toolParts(m)} />
                  {textOf(m) && <p>{textOf(m)}</p>}
                  {metrics && (
                    <small>
                      {metrics.tool_calls ? `${metrics.tool_calls} tool call${metrics.tool_calls > 1 ? 's' : ''}, ` : ''}{(metrics.latency_ms / 1000).toFixed(1)}s
                      {metrics.mode === 'basic' && <span title="The AI model is unavailable, so simple built-in rules answered. All safety checks still apply."> · basic mode, AI model unavailable</span>}
                    </small>
                  )}
                </article>
                {updates.filter((u) => u.after === i + 1).map((u) => <p key={u.text} className="update">{u.text}</p>)}
              </Fragment>
            );
          })}
          {status === 'submitted' && <p className="thinking">Genie is thinking…</p>}
          {waitingForYes && (
            <div className="chips">
              <button className="yes" onClick={() => send('Yes, place it')}>Yes, place it</button>
              <button onClick={() => send('Show me something else')}>Show me something else</button>
            </div>
          )}
          {(error || notice || voice.problem) && <p className="error" role="alert">{notice || voice.problem || 'Genie could not answer. Please send that again.'}</p>}
          <div ref={end} />
        </div>

        <form className="composer" onSubmit={(e: FormEvent) => { e.preventDefault(); send(input); }}>
          <input aria-label="Message Genie" value={input} onChange={(e) => setInput(e.target.value)} maxLength={1000}
            placeholder={voice.listening ? 'Listening…' : 'Paneer biryani under 300, no nuts'} autoComplete="off" />
          {voice.supported && <>
            <button type="button" className="tool" aria-pressed={voice.listening} onClick={voice.toggleListening}>{voice.listening ? 'Stop' : 'Speak'}</button>
            <button type="button" className="tool" title="Voice language" onClick={() => voice.setLang(voice.lang === 'en-IN' ? 'hi-IN' : 'en-IN')}>{voice.lang === 'en-IN' ? 'EN' : 'हिं'}</button>
            <button type="button" className="tool wide" aria-pressed={voice.speaks} onClick={voice.toggleSpeaks}>Read aloud</button>
          </>}
          <button className="primary" disabled={busy || !input.trim()}>Send</button>
        </form>
      </main>

      <aside>
        {order && <OrderStatus order={order} onCancel={() => act(api(`/api/orders/${order.order_id}/cancel`, 'POST'))} />}
        <Ticket cart={cart} busy={busy} onPreview={() => send('Review my order')}
          onQuantity={(dish_id, quantity) => act(api('/api/cart', 'POST', { dish_id, quantity, mode: 'set' }))} />
      </aside>

      {dialog === 'profile' && <ProfileDialog profile={profile} onSaved={onProfile} onClose={() => setDialog(null)} />}
      {dialog === 'connect' && <ConnectDialog onClose={() => setDialog(null)} />}
    </div>
  );
}
