import { emailError, INVALID_EMAIL_ERROR, isValidEmail, normalizeEmail } from '../../supabase/functions/_shared/email-policy.ts';

const AUTH_EMAIL_EXCEPTIONS = ['toma.ttora@gmail.com', 'bokich.nik@gmail.com'].join(',');
const CORPORATE_EMAIL_REQUIRED = 'Для участия в адвент-календаре необходимо использовать корпоративную почту @geropharm.com';

export class AuthEmailValidationError extends Error {}

export function getEmailError(value: unknown): string | null {
  return isValidEmail(value) ? null : INVALID_EMAIL_ERROR;
}

export function getAuthEmailError(value: unknown): string | null {
  const error = emailError(value, true, AUTH_EMAIL_EXCEPTIONS);
  return error && error !== INVALID_EMAIL_ERROR ? CORPORATE_EMAIL_REQUIRED : error;
}

export function requireAuthEmail(value: string): string {
  const error = getAuthEmailError(value);
  if (error) throw new AuthEmailValidationError(error);
  return normalizeEmail(value);
}
