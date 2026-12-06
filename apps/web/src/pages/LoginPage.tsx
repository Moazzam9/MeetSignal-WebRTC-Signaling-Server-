import { useRef, useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { SignInIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { FormField } from '../components/FormField';
import { ApiClientError } from '../lib/api-client';
import { sanitizeRedirectPath } from '../lib/auth-redirect';
import { useAuth } from '../state/use-auth';

interface LoginErrors {
  email?: string | undefined;
  password?: string | undefined;
}

export function LoginPage() {
  const { login } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'));

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<LoginErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const summaryRef = useRef<HTMLDivElement | null>(null);

  const validate = (nextEmail = email, nextPassword = password): LoginErrors => {
    const next: LoginErrors = {};
    if (!nextEmail.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(nextEmail.trim())) {
      next.email = 'Enter a valid email address';
    }
    if (nextPassword.length === 0) {
      next.password = 'Enter your password';
    }
    return next;
  };

  const handleSubmit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    setServerError(null);
    const nextErrors = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      summaryRef.current?.focus();
      return;
    }

    setSubmitting(true);
    try {
      await login({ email: email.trim(), password });
      void navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to sign in right now';
      setServerError(msg);
      summaryRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const hasFieldErrors = Boolean(errors.email ?? errors.password);

  return (
    <main className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <div className="rounded-xl border border-border bg-card p-6 shadow-md sm:p-8">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Sign in to MeetSignal
          </h1>
          <p className="text-sm text-muted-foreground">
            Host rooms, manage participants, and join encrypted WebRTC calls.
          </p>
        </div>

        {hasFieldErrors || serverError ? (
          <div
            ref={summaryRef}
            role="alert"
            tabIndex={-1}
            className="mt-5 rounded-lg border border-destructive/50 bg-destructive/10 p-3.5 text-sm text-foreground"
          >
            <div className="flex items-start gap-2">
              <WarningCircleIcon
                size={18}
                weight="fill"
                className="mt-0.5 shrink-0 text-destructive"
                aria-hidden="true"
              />
              <div className="space-y-1">
                <p className="font-semibold">
                  {serverError ?? 'Please fix the highlighted fields'}
                </p>
                {hasFieldErrors ? (
                  <ul className="list-disc pl-4 text-xs text-muted-foreground">
                    {errors.email ? (
                      <li>
                        <a href="#login-email" className="underline">
                          {errors.email}
                        </a>
                      </li>
                    ) : null}
                    {errors.password ? (
                      <li>
                        <a href="#login-password" className="underline">
                          {errors.password}
                        </a>
                      </li>
                    ) : null}
                  </ul>
                ) : null}
              </div>
            </div>
          </div>
        ) : null}

        <form
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
          className="mt-6 space-y-4"
          noValidate
        >
          <FormField
            id="login-email"
            type="email"
            label="Email Address"
            autoComplete="email"
            placeholder="you@company.com"
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
            onBlur={() => {
              setErrors((prev) => ({ ...prev, email: validate().email }));
            }}
            error={errors.email}
          />

          <FormField
            id="login-password"
            type="password"
            label="Password"
            autoComplete="current-password"
            placeholder="Enter your password"
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
            onBlur={() => {
              setErrors((prev) => ({ ...prev, password: validate().password }));
            }}
            error={errors.password}
          />

          <button
            type="submit"
            disabled={submitting}
            className="inline-flex w-full min-h-[46px] items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90 disabled:opacity-60"
          >
            <SignInIcon size={18} weight="bold" aria-hidden="true" />
            <span>{submitting ? 'Signing in...' : 'Sign In'}</span>
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          New to MeetSignal?{' '}
          <Link
            to={`/register${redirectTarget !== '/' ? `?redirect=${encodeURIComponent(redirectTarget)}` : ''}`}
            className="font-semibold text-secondary underline-offset-4 hover:underline"
          >
            Create an account
          </Link>
        </p>
      </div>
    </main>
  );
}
