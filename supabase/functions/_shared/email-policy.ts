export const CORPORATE_EMAIL_DOMAIN = 'geropharm.com';
export const INVALID_EMAIL_ERROR = 'Укажите корректный email-адрес.';

/** Fail closed: only the exact environment string "false" disables the policy. */
export function enforceCorporateEmail(value: unknown): boolean {
  return value !== 'false';
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

/** Internet mailbox: ASCII dot-atom local part and DNS domain (IDN as punycode). */
export function isValidEmail(value: unknown): value is string {
  if (typeof value !== 'string' || /[\r\n\0]/.test(value)) return false;
  const email = normalizeEmail(value);
  if (email.length > 254) return false;
  const parts = email.split('@');
  if (parts.length !== 2) return false;
  const [local = '', domain = ''] = parts;
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..')
    || !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/i.test(local)) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every(label =>
    /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function emailError(value: unknown, corporateOnly = true, allowedEmailExceptions?: string): string | null {
  if (!isValidEmail(value)) return INVALID_EMAIL_ERROR;
  if (!corporateOnly) return null;

  const email = normalizeEmail(value);
  if (email.split('@')[1] === CORPORATE_EMAIL_DOMAIN) return null;
  if (allowedEmailExceptions?.split(',').some(exception => normalizeEmail(exception) === email)) return null;
  return 'Укажите корпоративную почту @geropharm.com.';
}
