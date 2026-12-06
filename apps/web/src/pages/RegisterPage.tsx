import { useRef, useState, type SyntheticEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { UserPlusIcon, WarningCircleIcon } from '@phosphor-icons/react';
import { FormField } from '../components/FormField';
import { ApiClientError } from '../lib/api-client';
import { sanitizeRedirectPath } from '../lib/auth-redirect';
import { useAuth } from '../state/use-auth';

interface RegisterErrors {
  email?: string | undefined;
  displayName?: string | undefined;
  password?: string | undefined;
}

export function RegisterPage() {
  const { register } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const redirectTarget = sanitizeRedirectPath(searchParams.get('redirect'));

  const [email, setEmail] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<RegisterErrors>({});
  const [serverError, setServerError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const summaryRef = useRef<HTMLDivElement | null>(null);

  const validate = (): RegisterErrors => {
    const next: RegisterErrors = {};
    if (!email.trim() || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      next.email = 'Enter a valid email address';
    }
    if (displayName.trim().length < 2 || displayName.trim().length > 64) {
      next.displayName = 'Display name must be 2 to 64 characters';
    }
    if (password.length < 8) {
      next.password = 'Password must be at least 8 characters';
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
      await register({
        email: email.trim(),
        displayName: displayName.trim(),
        password,
      });
      void navigate(redirectTarget, { replace: true });
    } catch (err: unknown) {
      const msg = err instanceof ApiClientError ? err.message : 'Registration failed';
      setServerError(msg);
      summaryRef.current?.focus();
    } finally {
      setSubmitting(false);
    }
  };

  const hasFieldErrors = Boolean(errors.displayName ?? errors.email ?? errors.password);

  return (
    <main className="mx-auto max-w-md px-4 py-12 sm:px-6">
      <div className="rounded-xl border border-border bg-card p-6 shadow-md sm:p-8">
        <div className="space-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">Create your account</h1>
          <p className="text-sm text-muted-foreground">
            Start hosting secure WebRTC video rooms with guest invite links.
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
                    {errors.displayName ? (
                      <li>
                        <a href="#register-name" className="underline">
                          {errors.displayName}
                        </a>
                      </li>
                    ) : null}
                    {errors.email ? (
                      <li>
                        <a href="#register-email" className="underline">
                          {errors.email}
                        </a>
                      </li>
                    ) : null}
                    {errors.password ? (
                      <li>
                        <a href="#register-password" className="underline">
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
            id="register-name"
            label="Display Name"
            autoComplete="name"
            placeholder="Alex Rivera"
            value={displayName}
            onChange={(e) => {
              setDisplayName(e.target.value);
            }}
            onBlur={() => {
              setErrors((prev) => ({ ...prev, displayName: validate().displayName }));
            }}
            error={errors.displayName}
          />

          <FormField
            id="register-email"
            type="email"
            label="Email Address"
            autoComplete="email"
            placeholder="alex@company.com"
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
            id="register-password"
            type="password"
            label="Password"
            autoComplete="new-password"
            placeholder="Minimum 8 characters"
            hint="At least 8 characters; hashed with Argon2id."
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
            <UserPlusIcon size={18} weight="bold" aria-hidden="true" />
            <span>{submitting ? 'Creating account...' : 'Create Account'}</span>
          </button>
        </form>

        <p className="mt-6 text-center text-sm text-muted-foreground">
          Already have an account?{' '}
          <Link
            to={`/login${redirectTarget !== '/' ? `?redirect=${encodeURIComponent(redirectTarget)}` : ''}`}
            className="font-semibold text-secondary underline-offset-4 hover:underline"
          >
            Sign in
          </Link>
        </p>
      </div>
    </main>
  );
}
