import { INVALID_EMAIL_ERROR, isValidEmail } from '../../supabase/functions/_shared/email-policy.ts';

export function getEmailError(value: unknown): string | null {
  return isValidEmail(value) ? null : INVALID_EMAIL_ERROR;
}

export function assertEmailAllowed(value: unknown): void {
  const error = getEmailError(value);
  if (error) throw new Error(error);
}
