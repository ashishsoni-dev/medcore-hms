/** Client-side guidance only. The API independently validates all input. */
export function passwordIssue(password: string): string | null {
  if (password.includes('\0')) return 'Password cannot contain NUL characters.';
  if (
    password.length < 8 ||
    !/[A-Za-z]/.test(password) ||
    !/[0-9]/.test(password) ||
    !/[^A-Za-z0-9\s]/.test(password)
  ) {
    return 'Use at least 8 characters, including a letter, a number and a special character.';
  }
  if (new TextEncoder().encode(password).length > 72) {
    return 'Use a password no longer than 72 UTF-8 bytes.';
  }
  return null;
}

export function normalizeOtp(value: string): string {
  return value.replace(/[^0-9]/g, '').slice(0, 6);
}
