import { useState, type FormEvent } from 'react';
import { Brain, Eye, EyeOff, Lock, Mail, User } from 'lucide-react';
import { brainApi, type AuthUserProfile } from '../api/brainApi';

interface AuthGateProps {
  hasAccount: boolean;
  onAuthenticated: (user: AuthUserProfile, token: string) => void;
}

export function AuthGate({ hasAccount, onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'signup' | 'signin'>(hasAccount ? 'signin' : 'signup');
  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeMode = hasAccount ? 'signin' : mode;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      if (activeMode === 'signup') {
        const res = await brainApi.signUp({
          email: email.trim(),
          display_name: displayName.trim(),
          password,
        });
        onAuthenticated(res.user, res.token);
      } else {
        const res = await brainApi.signIn({
          email: email.trim(),
          password,
        });
        onAuthenticated(res.user, res.token);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-6">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-8 space-y-6">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-md bg-blue-50 text-blue-600">
            <Brain className="h-5 w-5" />
          </div>
          <div>
            <h1 className="font-display text-lg font-bold tracking-tight text-slate-900">
              Javar AI Brain
            </h1>
            <p className="text-xs text-slate-500">
              {activeMode === 'signup'
                ? 'Initialize the single owner account for this Brain instance'
                : 'Sign in to access your memory workspace'}
            </p>
          </div>
        </div>

        {!hasAccount && (
          <div className="grid grid-cols-2 rounded-md border border-slate-200 bg-slate-50 p-1 text-xs font-medium">
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setError(null);
              }}
              className={`rounded py-1.5 transition-colors whitespace-nowrap ${
                activeMode === 'signup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign Up
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setError(null);
              }}
              className={`rounded py-1.5 transition-colors whitespace-nowrap ${
                activeMode === 'signin' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Sign In
            </button>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs font-medium text-red-800">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          {activeMode === 'signup' && (
            <div className="space-y-1.5">
              <label htmlFor="auth-display-name" className="block text-xs font-medium text-slate-700">
                Owner Name
              </label>
              <div className="relative">
                <User className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  id="auth-display-name"
                  type="text"
                  required
                  minLength={2}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ada Lovelace"
                  className="w-full rounded-md border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
                />
              </div>
            </div>
          )}

          <div className="space-y-1.5">
            <label htmlFor="auth-email" className="block text-xs font-medium text-slate-700">
              Email Address
            </label>
            <div className="relative">
              <Mail className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                id="auth-email"
                type="email"
                required
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="owner@javar.ai"
                className="w-full rounded-md border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="auth-password" className="block text-xs font-medium text-slate-700">
              Password {activeMode === 'signup' && <span className="text-slate-400">(minimum 8 characters)</span>}
            </label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                id="auth-password"
                type={showPassword ? 'text' : 'password'}
                required
                minLength={activeMode === 'signup' ? 8 : 1}
                autoComplete={activeMode === 'signup' ? 'new-password' : 'current-password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
                className="w-full rounded-md border border-slate-200 bg-white py-2 pl-9 pr-10 text-sm text-slate-900 placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowPassword((prev) => !prev)}
                className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-600"
                aria-label={showPassword ? 'Hide password' : 'Show password'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          <button
            type="submit"
            disabled={submitting}
            className="w-full rounded-md bg-blue-600 px-4 py-2.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-60 transition-colors"
          >
            {submitting
              ? activeMode === 'signup'
                ? 'Creating Account...'
                : 'Signing In...'
              : activeMode === 'signup'
                ? 'Create Single-User Account'
                : 'Sign In to Brain'}
          </button>
        </form>

        <div className="border-t border-slate-100 pt-4 text-[11px] text-slate-500 flex items-center justify-between">
          <span>Single-user protected workspace</span>
          <span className="font-mono text-slate-600">PostgreSQL + Python Ready</span>
        </div>
      </div>
    </div>
  );
}
