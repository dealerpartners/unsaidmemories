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
    <main className="auth-wrap">
      {/* Left — brand */}
      <aside className="auth-brand">
        <div className="auth-orb auth-orb-one" />
        <div className="auth-orb auth-orb-two" />
        <a href="https://unsaidmemories.com" className="auth-wordmark" aria-label="UnSaid home">
          un<span>said</span>
          <i>®</i>
        </a>
        <div className="auth-brand-copy">
          <span className="eyebrow light">
            <span className="eyebrow-line" /> Staff only
          </span>
          <h1>
            Welcome <em>back.</em>
          </h1>
          <p>Your store, orders, and customers — all in one place, ready when you are.</p>
        </div>
        <div className="auth-brand-foot">
          <span>Thoughtfully made for connection</span>
        </div>
      </aside>

      {/* Right — form */}
      <section className="auth-form-col">
        <div className="auth-form-inner">
          <h2>Admin sign-in</h2>
          <p>Sign in to the UnSaid admin dashboard.</p>
          {error && ERRORS[error] && <p className="auth-error">{ERRORS[error]}</p>}
          {formError && <p className="auth-error">{formError}</p>}
          <a href={href} className="auth-google">
            Sign in with Google
          </a>
          <div className="auth-or">or sign in with email</div>
          <form onSubmit={signInWithPassword}>
            <div className="auth-field">
              <label htmlFor="email">Email</label>
              <input
                id="email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="email"
              />
            </div>
            <div className="auth-field">
              <label htmlFor="password">Password</label>
              <input
                id="password"
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
              />
            </div>
            <button type="submit" className="auth-submit" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign in'}
            </button>
          </form>
        </div>
      </section>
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
