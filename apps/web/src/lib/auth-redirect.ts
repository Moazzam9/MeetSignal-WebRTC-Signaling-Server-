/**
 * Prevents open redirects and protocol-relative URL bypasses (e.g. "//evil.com", "/\\evil.com").
 */
export function sanitizeRedirectPath(raw: string | null | undefined): string {
  if (!raw) return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return '/';
  }
  return trimmed;
}
