import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import {
  ListIcon,
  MoonIcon,
  PulseIcon,
  SignOutIcon,
  SunIcon,
  VideoCameraIcon,
  XIcon,
} from '@phosphor-icons/react';
import { useAuth } from '../state/use-auth';
import { useTheme } from '../state/use-theme';

export function AppHeader() {
  const { user, logout } = useAuth();
  const { theme, toggleTheme } = useTheme();
  const location = useLocation();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setMenuOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const navLinkClass = (active: boolean) =>
    `flex min-h-[44px] items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition-colors duration-200 ${
      active
        ? 'bg-muted text-foreground'
        : 'text-muted-foreground hover:bg-muted/70 hover:text-foreground'
    }`;

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-card/95 backdrop-blur-sm">
      <div className="relative mx-auto flex min-h-[64px] max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-2 sm:px-6">
        <div className="flex items-center gap-4">
          <Link
            to="/"
            className="flex items-center gap-2.5 rounded-lg text-foreground transition-opacity duration-200 hover:opacity-90"
          >
            <img
              src="/logo.png"
              alt=""
              aria-hidden="true"
              className="h-12 w-12 rounded-lg object-contain"
            />
            <span>
              <span className="block text-base font-bold leading-tight tracking-tight">
                MeetSignal
              </span>
              <span className="block font-mono text-xs text-muted-foreground">
                WebRTC Video Rooms
              </span>
            </span>
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 md:flex">
            <Link to="/" className={navLinkClass(location.pathname === '/')}>
              <VideoCameraIcon size={16} aria-hidden="true" />
              <span>Lobby</span>
            </Link>
            <Link to="/status" className={navLinkClass(location.pathname === '/status')}>
              <PulseIcon size={16} aria-hidden="true" />
              <span>Status</span>
            </Link>
          </nav>
        </div>

        <div className="flex items-center gap-2">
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
            <span className="hidden lg:inline">{theme === 'dark' ? 'Light' : 'Dark'}</span>
          </button>

          <div className="hidden items-center gap-2 md:flex">
            {user ? (
              <>
                <span className="rounded-lg border border-border bg-muted px-3 py-2 text-xs font-medium text-muted-foreground">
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
              </>
            ) : (
              <>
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
              </>
            )}
          </div>

          <button
            type="button"
            onClick={() => {
              setMenuOpen((prev) => !prev);
            }}
            aria-expanded={menuOpen}
            aria-controls="mobile-nav-menu"
            aria-label={menuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            className="inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg border border-border bg-muted text-foreground transition-colors duration-200 hover:border-primary/60 md:hidden"
          >
            {menuOpen ? (
              <XIcon size={20} weight="bold" aria-hidden="true" />
            ) : (
              <ListIcon size={20} weight="bold" aria-hidden="true" />
            )}
          </button>
        </div>

        {menuOpen ? (
          <nav
            id="mobile-nav-menu"
            aria-label="Mobile navigation"
            className="absolute inset-x-0 top-full border-b border-border bg-card shadow-lg md:hidden"
          >
            <div className="space-y-1 px-4 py-3 sm:px-6">
              <Link to="/" className={navLinkClass(location.pathname === '/')}>
                <VideoCameraIcon size={16} aria-hidden="true" />
                <span>Lobby</span>
              </Link>
              <Link to="/status" className={navLinkClass(location.pathname === '/status')}>
                <PulseIcon size={16} aria-hidden="true" />
                <span>Status</span>
              </Link>

              <div className="my-2 border-t border-border" />

              {user ? (
                <>
                  <p className="px-3 pb-1 text-xs font-medium text-muted-foreground">
                    Signed in as {user.displayName}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      setMenuOpen(false);
                      void logout();
                    }}
                    className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-foreground transition-colors duration-200 hover:bg-muted"
                  >
                    <SignOutIcon size={16} aria-hidden="true" />
                    <span>Sign Out</span>
                  </button>
                </>
              ) : (
                <div className="grid grid-cols-1 gap-2 pt-1">
                  <Link
                    to="/login"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg border border-primary px-4 py-2 text-sm font-semibold text-secondary transition-colors duration-200 hover:bg-primary/10"
                  >
                    Sign In
                  </Link>
                  <Link
                    to="/register"
                    className="inline-flex min-h-[44px] items-center justify-center rounded-lg bg-accent px-4 py-2 text-sm font-semibold text-on-accent transition-opacity duration-200 hover:opacity-90"
                  >
                    Create Account
                  </Link>
                </div>
              )}
            </div>
          </nav>
        ) : null}
      </div>
    </header>
  );
}
