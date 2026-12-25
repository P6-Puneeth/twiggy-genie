'use client';
import { useState, type FormEvent } from 'react';
import { api } from './api';
import { BLANK_PROFILE, ProfileFields } from './profile-fields';

// Public test accounts, also listed in the README. They are shared, so each visit starts a new chat.
const DEMO = [
  { email: 'asha@twiggy.test', name: 'Asha', note: 'Vegetarian, peanut allergy, Bengaluru, ₹500' },
  { email: 'jignesh@twiggy.test', name: 'Jignesh', note: 'Jain, Mumbai, ₹400' },
  { email: 'ravi@twiggy.test', name: 'Ravi', note: 'Eats everything, shellfish allergy, Hyderabad, ₹800' },
];

export function Welcome({ onIn }: { onIn: () => Promise<unknown> }) {
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [profile, setProfile] = useState(BLANK_PROFILE);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function enter(path: string, data: object, freshChat = false) {
    setBusy(true); setError('');
    try { await api(path, 'POST', data); if (freshChat) await api('/api/chat', 'DELETE'); await onIn(); } catch (e) { setError((e as Error).message); setBusy(false); }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    void (mode === 'login' ? enter('/api/auth/login', { email, password }) : enter('/api/auth/signup', { email, password, name, ...profile }));
  }

  return (
    <main className="welcome">
      <section className="pitch">
        <p className="wordmark">twiggy</p>
        <h1>Say what you feel like eating.</h1>
        <p className="lede">Genie searches 120 restaurants, keeps to your diet, allergies and budget, and orders only after you say yes.</p>
        <div className="demo">
          <h2>Try it as</h2>
          {DEMO.map((d) => (
            <button key={d.email} type="button" disabled={busy} onClick={() => enter('/api/auth/login', { email: d.email, password: 'twiggy-demo' }, true)}>
              <strong>{d.name}</strong><span>{d.note}</span>
            </button>
          ))}
        </div>
      </section>
      <form className="sheet" onSubmit={submit}>
        <h2>{mode === 'login' ? 'Log in' : 'Create your account'}</h2>
        {mode === 'signup' && <label className="field">Name<input required maxLength={60} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} /></label>}
        <label className="field">Email<input required type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} /></label>
        <label className="field">Password
          <input required type="password" minLength={8} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {mode === 'signup' && <ProfileFields value={profile} onChange={setProfile} />}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'One moment…' : mode === 'login' ? 'Log in' : 'Create account'}</button>
        <button type="button" className="link" onClick={() => { setMode(mode === 'login' ? 'signup' : 'login'); setError(''); }}>
          {mode === 'login' ? 'New here? Create an account' : 'Have an account? Log in'}
        </button>
      </form>
    </main>
  );
}
