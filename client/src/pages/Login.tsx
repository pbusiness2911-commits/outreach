import { useState } from 'react';
import { api } from '../api';
import logo from '../assets/logo.png';

export function Login({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-navy px-4">
      <img src={logo} alt="Conversion Labs" className="mb-8 h-12 w-auto" />
      <form
        className="w-full max-w-sm overflow-hidden rounded-2xl bg-white p-8"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            await api('/login', { body: { password } });
            onDone();
          } catch (err: any) {
            setError(err.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <h1 className="mb-1 text-xl font-extrabold tracking-tight">Welcome back</h1>
        <p className="mb-6 text-sm text-ink-soft">Enter your password to open Conversion Hub.</p>
        <input className="input" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" aria-label="Password" />
        {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
        <button className="btn-primary mt-4 w-full justify-center py-2.5" disabled={busy || !password}>Log in</button>
      </form>
    </div>
  );
}
