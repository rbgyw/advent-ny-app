// Reject whole samples missing a required class. All accepted combinations
// are equiprobable (64 symbols, exactly 6 uniformly random bits per index).
const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@';

export function generatePassword() {
  const bytes = new Uint8Array(8);
  for (;;) {
    crypto.getRandomValues(bytes);
    const value = Array.from(bytes, byte => alphabet[byte & 63]).join('');
    if (/[A-Z]/.test(value) && /[a-z]/.test(value) && /[0-9]/.test(value) && /[!@]/.test(value)) {
      return value;
    }
  }
}
