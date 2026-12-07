import { useEffect, useRef, useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  InfoIcon,
  PlayCircleIcon,
  SignInIcon,
  SparkleIcon,
  UsersThreeIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react';
import type { DemoAccountSummary, DemoConfigResponse } from '@meetsignal/shared';
import { FormField } from '../components/FormField';
import { ApiClientError } from '../lib/api-client';
import { fetchDemoConfig } from '../lib/auth-api';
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

  const [demoConfig, setDemoConfig] = useState<DemoConfigResponse | null>(null);
  const [demoSigningIn, setDemoSigningIn] = useState<string | null>(null);

  useEffect(() => {
    const cancelledRef = { current: false };
    void (async () => {
      try {
        const config = await fetchDemoConfig();
        if (!cancelledRef.current) {
          setDemoConfig(config);
        }
      } catch {
        // Demo config is optional; ignore failures so normal sign-in still works.
      }
    })();
    return () => {
      cancelledRef.current = true;
    };
  }, []);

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

  const handleDemoSignIn = async (account: DemoAccountSummary) => {
    setServerError(null);
    setDemoSigningIn(account.role);
    try {
      await login({ email: account.email, password: account.password });
      void navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof ApiClientError ? err.message : 'Unable to sign in right now';
      setServerError(msg);
      summaryRef.current?.focus();
    } finally {
      setDemoSigningIn(null);
    }
  };

  const hasFieldErrors = Boolean(errors.email ?? errors.password);
  const demoMode = demoConfig?.demoMode === true;

  return (
    <main className="mx-auto max-w-md px-4 py-12 sm:px-6">
      {demoMode ? (
        <div
          data-testid="demo-banner"
          className="mb-5 flex items-start gap-3 rounded-xl border border-primary/40 bg-primary/10 p-3.5 text-sm text-foreground"
        >
          <SparkleIcon
            size={20}
            weight="fill"
            className="mt-0.5 shrink-0 text-primary"
            aria-hidden="true"
          />
          <div className="space-y-0.5">
            <p className="font-semibold">Demo mode</p>
            <p className="text-xs text-muted-foreground">
              Explore MeetSignal without an account. This is a shared public demo, so please avoid
              entering real names, emails, or secrets.
            </p>
          </div>
        </div>
      ) : null}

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

      {demoMode ? (
        <div
          data-testid="demo-credentials-card"
          className="mt-5 rounded-xl border border-border bg-card p-6 shadow-md sm:p-8"
        >
          <div className="flex items-center gap-2">
            <UsersThreeIcon
              size={20}
              weight="duotone"
              className="text-primary"
              aria-hidden="true"
            />
            <h2 className="text-lg font-bold tracking-tight text-foreground">Demo credentials</h2>
          </div>
          <p className="mt-1.5 text-sm text-muted-foreground">
            Pick a role below to sign in instantly — no password typing required.
          </p>

          <ul className="mt-4 space-y-3">
            {demoConfig.accounts.map((account) => (
              <li key={account.role} className="rounded-lg border border-border bg-muted/40 p-3.5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-0.5">
                    <p className="text-sm font-semibold text-foreground">{account.label}</p>
                    <dl className="space-y-0.5 font-mono text-xs text-muted-foreground">
                      <div className="flex gap-1.5">
                        <dt className="sr-only">Email</dt>
                        <dd className="break-all">{account.email}</dd>
                      </div>
                      <div className="flex gap-1.5">
                        <dt className="sr-only">Password</dt>
                        <dd className="break-all">{account.password}</dd>
                      </div>
                    </dl>
                  </div>
                  <button
                    type="button"
                    data-testid={`demo-signin-${account.role}`}
                    disabled={demoSigningIn !== null}
                    onClick={() => {
                      void handleDemoSignIn(account);
                    }}
                    className="inline-flex min-h-[40px] items-center justify-center gap-2 rounded-lg border border-primary/60 bg-primary/10 px-3.5 py-2 text-sm font-semibold text-foreground transition-colors duration-200 hover:bg-primary/20 disabled:opacity-60"
                  >
                    <SignInIcon size={16} weight="bold" aria-hidden="true" />
                    <span>
                      {demoSigningIn === account.role
                        ? 'Signing in...'
                        : `Sign in as demo ${account.role}`}
                    </span>
                  </button>
                </div>
              </li>
            ))}
          </ul>

          <div
            data-testid="demo-two-tabs-note"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-border bg-muted/40 p-3.5"
          >
            <InfoIcon
              size={18}
              weight="fill"
              className="mt-0.5 shrink-0 text-secondary"
              aria-hidden="true"
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              <span className="font-semibold text-foreground">Try it with two tabs:</span> open this
              app in two browser windows and sign in as the demo host in one and the demo guest in
              the other. As the host, create a room with the waiting room enabled, then join as the
              guest in the second window to approve them and try the moderator controls — no second
              person needed.
            </p>
          </div>

          <Link
            to="/preview"
            data-testid="demo-preview-link"
            className="mt-4 inline-flex min-h-[44px] w-full items-center justify-center gap-2 rounded-lg border-2 border-primary bg-transparent px-5 py-2.5 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
          >
            <PlayCircleIcon size={18} aria-hidden="true" />
            <span>Preview the call experience</span>
          </Link>
        </div>
      ) : null}
    </main>
  );
}
