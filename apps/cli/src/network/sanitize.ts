/** Strip `user:pass@` userinfo from any URL embedded in the string (keeps the host). */
export function stripUrlCredentials(s: string): string {
  return s.replace(/([a-z][a-z0-9+.-]*:\/\/)[^/@\s]+@/gi, "$1[redacted-creds]@");
}
