'use client';

import { Suspense, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { createBrowserClient } from '@supabase/ssr';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from '@/lib/supabaseConfig';

const ERRORS: Record<string, string> = {
  staff: 'That account is signed in but has no staff access to this dashboard.',
  google_not_configured: 'Google sign-in is not configured yet.',
  google_unavailable: 'Google sign-in could not start. Try again.',
  google_failed: 'Google sign-in failed. Try again.',
  session_failed: 'Your session could not be started. Try again.',
  invalid_login: 'Wrong email or password.',
};

function LoginCard() {
  const params = useSearchParams();
  const router = useRouter();
  const next = params.get('next') || '/';
  const error = params.get('error');
  const href = `https://unsaidmemories.com/api/auth/google?portal=admin&next=${encodeURIComponent(next)}`;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');

  async function signInWithPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setFormError('');
    const supabase = createBrowserClient(SUPABASE_URL, SUPABASE_ANON_KEY);
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false);
    if (error) {
      setFormError(ERRORS.invalid_login);
      return;
    }
    router.push(next);
    router.refresh();
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: '#f6f6f4',
        fontFamily: 'system-ui, -apple-system, Segoe UI, Roboto, sans-serif',
      }}
    >
      <div
        style={{
          background: '#fff',
          border: '1px solid #e3e3de',
          borderRadius: 12,
          padding: '36px 40px',
          width: 360,
          maxWidth: '90vw',
          textAlign: 'center',
        }}
      >
        <div style={{ fontSize: 22, fontWeight: 700, color: '#14231a' }}>Unsaid</div>
        <p style={{ color: '#5a655e', fontSize: 14, margin: '8px 0 24px' }}>
          Admin sign-in. Staff only.
        </p>
        {error && ERRORS[error] && (
          <p style={{ color: '#b3261e', fontSize: 13, margin: '0 0 16px' }}>{ERRORS[error]}</p>
        )}
        <a
          href={href}
          style={{
            display: 'block',
            width: '100%',
            padding: '12px 16px',
            fontSize: 15,
            fontWeight: 600,
            color: '#fff',
            background: '#1a7f37',
            borderRadius: 8,
            textDecoration: 'none',
            boxSizing: 'border-box',
          }}
        >
          Sign in with Google
        </a>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, margin: '20px 0 16px', color: '#8a938c', fontSize: 12 }}>
          <span style={{ flex: 1, borderTop: '1px solid #e3e3de' }} />
          or sign in with email
          <span style={{ flex: 1, borderTop: '1px solid #e3e3de' }} />
        </div>
        {formError && (
          <p style={{ color: '#b3261e', fontSize: 13, margin: '0 0 12px' }}>{formError}</p>
        )}
        <form onSubmit={signInWithPassword} style={{ textAlign: 'left' }}>
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#14231a', marginBottom: 6 }}>
            Email
          </label>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            style={{ display: 'block', width: '100%', padding: '10px 12px', fontSize: 14, border: '1px solid #d5d5cf', borderRadius: 8, boxSizing: 'border-box', marginBottom: 12 }}
          />
          <label style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#14231a', marginBottom: 6 }}>
            Password
          </label>
          <input
            type="password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="current-password"
            style={{ display: 'block', width: '100%', padding: '10px 12px', fontSize: 14, border: '1px solid #d5d5cf', borderRadius: 8, boxSizing: 'border-box', marginBottom: 16 }}
          />
          <button
            type="submit"
            disabled={busy}
            style={{ display: 'block', width: '100%', padding: '12px 16px', fontSize: 15, fontWeight: 600, color: '#14231a', background: '#fff', border: '1px solid #14231a', borderRadius: 8, cursor: busy ? 'wait' : 'pointer', boxSizing: 'border-box' }}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>
      </div>
    </main>
  );
}

export default function LoginPage() {
  return (
    <Suspense>
      <LoginCard />
    </Suspense>
  );
}
