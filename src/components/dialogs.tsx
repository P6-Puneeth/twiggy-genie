'use client';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, type Profile } from './api';
import { ProfileFields } from './profile-fields';

function Dialog({ title, onClose, children }: { title: string; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog ref={ref} className="sheet" onClose={onClose} aria-label={title}>
      <header><h2>{title}</h2><button type="button" className="link" onClick={() => ref.current?.close()}>Close</button></header>
      {children}
    </dialog>
  );
}

export function ProfileDialog({ profile, onSaved, onClose }: { profile: Profile; onSaved: (p: Profile) => void; onClose: () => void }) {
  const [value, setValue] = useState<Pick<Profile, 'address' | 'city' | 'diet' | 'allergens' | 'budget'>>(profile);
  const [error, setError] = useState('');
  async function save(e: FormEvent) {
    e.preventDefault();
    const { address, city, diet, allergens, budget } = value;
    try { onSaved(await api<Profile>('/api/me', 'PUT', { address, city, diet, allergens, budget })); onClose(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <Dialog title="Address and food rules" onClose={onClose}>
      <form onSubmit={save}>
        <p className="hint">Twiggy checks these on every order. Genie cannot change them.</p>
        <ProfileFields value={value} onChange={setValue} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary">Save</button>
      </form>
    </Dialog>
  );
}

export function ConnectDialog({ onClose }: { onClose: () => void }) {
  const [token, setToken] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const url = `${window.location.origin}/mcp`;
  const command = `claude mcp add --transport http twiggy ${url} --header "Authorization: Bearer ${token || 'YOUR_TOKEN'}"`;
  return (
    <Dialog title="Order from your own assistant" onClose={onClose}>
      <p>Twiggy is an MCP server. Claude Code, Cursor or MCP Inspector can order for you with the same eight tools and the same safety checks as Genie.</p>
      <p className="hint">Server address</p>
      <code className="code">{url}</code>
      {!token && <button className="primary" onClick={() => api<{ token: string }>('/api/mcp-token', 'POST').then((r) => setToken(r.token), (e) => setError(e.message))}>Create my token</button>}
      {error && <p className="error" role="alert">{error}</p>}
      {token && <>
        <p className="hint">Run this for Claude Code. The token acts as you, so keep it private. It is shown only once.</p>
        <code className="code">{command}</code>
        <button className="primary" onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true))}>{copied ? 'Copied' : 'Copy command'}</button>
      </>}
    </Dialog>
  );
}
