import { Link, useLocation } from 'react-router-dom';
import {
  BroadcastIcon,
  MoonIcon,
  PulseIcon,
  SignOutIcon,
  SunIcon,
  VideoCameraIcon,
} from '@phosphor-icons/react';
import { useAuth } from '../state/use-auth';
import { useTheme } from '../state/use-theme';

export function AppHeader() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
        <div className="flex items-center gap-4">
          <Link
            to="/"
            className="flex items-center gap-2.5 rounded-lg text-foreground transition-opacity duration-200 hover:opacity-90"
          >
            <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-primary/15 text-secondary ring-1 ring-primary/40">
              <BroadcastIcon size={22} weight="duotone" aria-hidden="true" />
            </span>
            <span>
              <span className="block text-base font-bold leading-tight tracking-tight">
                MeetSignal
              </span>
              <span className="block font-mono text-xs text-muted-foreground">
                WebRTC Video Rooms
              </span>
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="flex items-center gap-1">
            <Link
              to="/"
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors duration-200 ${
                location.pathname === '/'
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
              }`}
            >
              <VideoCameraIcon size={16} aria-hidden="true" />
              <span>Lobby</span>
            </Link>
            <Link
              to="/status"
              className={`inline-flex min-h-[44px] items-center gap-1.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors duration-200 ${
                location.pathname === '/status'
                  ? 'bg-muted text-foreground'
                  : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
              }`}
            >
              <PulseIcon size={16} aria-hidden="true" />
              <span>Status</span>
            </Link>
          </nav>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center gap-2 rounded-lg border border-border bg-muted px-3 text-sm font-medium text-foreground transition-colors duration-200 hover:border-primary/60"
          >
            {theme === 'dark' ? (
              <SunIcon size={18} aria-hidden="true" />
            ) : (
              <MoonIcon size={18} aria-hidden="true" />
            )}
            <span className="hidden md:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          {user ? (
            <div className="flex items-center gap-2">
              <span className="hidden rounded-lg border border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground sm:inline-block">
                {user.displayName}
              </span>
              <button
                type="button"
                onClick={() => {
                  void logout();
                }}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-2 text-sm font-medium text-foreground transition-colors duration-200 hover:bg-muted"
              >
                <SignOutIcon size={16} aria-hidden="true" />
                <span>Sign Out</span>
              </button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Link
                to="/login"
                className="inline-flex min-h-[44px] items-center rounded-lg border border-primary px-3.5 py-2 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
              >
                Sign In
              </Link>
              <Link
                to="/register"
                className="inline-flex min-h-[44px] items-center rounded-lg bg-accent px-3.5 py-2 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
              >
                Create Account
              </Link>
            </div>
          )}
        </div>
      </div>
    </header>
  );
}
