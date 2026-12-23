import type { AuthResponseInfo } from '../lib/auth-transport';
import { AuthEmailValidationError } from './email-policy';

export type AuthOperation = 'register' | 'login' | 'resend' | 'verify' | 'restore' | 'logout' | 'password' | 'recover' | 'recovery_verify' | 'recovery_save';
export type AuthMode = 'register' | 'login';

export const uncertainOtpMessage = 'Не удалось подтвердить отправку кода. Проверьте электронную почту. Если письмо уже пришло, вы можете ввести полученный код';
export const OTP_COOLDOWN_MS = 60_000;

const knownCodes = [
  'otp_expired', 'otp_disabled', 'over_email_send_rate_limit', 'over_request_rate_limit',
  'hook_timeout', 'hook_timeout_after_retry', 'unexpected_failure', 'refresh_token_not_found',
  'refresh_token_already_used', 'session_not_found', 'session_expired', 'bad_jwt', 'user_not_found',
  'email_address_invalid', 'email_address_not_authorized', 'signup_disabled', 'email_provider_disabled',
  'validation_failed', 'same_password', 'hook_payload_invalid_content_type', 'hook_payload_over_size_limit',
] as const;
type KnownCode = typeof knownCodes[number];
export type AuthErrorCategory =
  | 'validation' | 'network' | 'timeout' | 'cancelled' | 'rate_limit' | 'invalid_code'
  | 'otp_unavailable' | 'hook' | 'server' | 'no_session' | 'invalid_session' | 'invalid_credentials' | 'unknown';

export interface AuthFailure {
  category: AuthErrorCategory;
  message: string | null;
  status?: number;
  code?: KnownCode;
  retryAfterMs?: number;
}

export function classifyAuthError(
  error: unknown, operation: AuthOperation, response: AuthResponseInfo = {}, mode?: AuthMode,
): AuthFailure {
  const value = (error ?? {}) as { code?: unknown; status?: unknown; name?: unknown; message?: unknown };
  const code = knownCodes.find(candidate => candidate === value.code);
  const rawStatus = response.status ?? value.status;
  const status = typeof rawStatus === 'number' && rawStatus >= 100 && rawStatus <= 599 ? rawStatus : undefined;
  const message = typeof value.message === 'string' ? value.message : '';
  const result = (category: AuthErrorCategory, text: string | null, retryAfter?: number): AuthFailure =>
    ({ category, message: text, status, code, retryAfterMs: retryAfter });
  const sending = operation === 'register' || operation === 'login' || operation === 'resend';

  if (error instanceof AuthEmailValidationError) return result('validation', error.message);
  // Password failures must not disclose whether an account exists or has a password.
  // Keep the OTP classification below unchanged.
  if (operation === 'password') {
    if (response.failure === 'cancelled') return result('cancelled', null);
    if (status === 429 || code === 'over_request_rate_limit' || code === 'over_email_send_rate_limit') {
      return result('rate_limit', 'Слишком много попыток. Подождите перед повторной попыткой.', response.retryAfterMs ?? 60_000);
    }
    if (code === 'hook_timeout' || code === 'hook_timeout_after_retry' ||
        code === 'hook_payload_invalid_content_type' || code === 'hook_payload_over_size_limit' ||
        /failed to reach hook within maximum time/i.test(message)) {
      return result('hook', 'Сервис авторизации временно недоступен. Попробуйте позже.');
    }
    if (response.failure === 'timeout' || status === 408 || value.name === 'TimeoutError' ||
        /timed? out|timeout/i.test(message)) {
      return result('timeout', 'Время ожидания ответа истекло. Попробуйте войти снова.');
    }
    if (response.failure === 'network' || ((status === undefined || status < 400) &&
        (value.name === 'AuthRetryableFetchError' || value.name === 'NetworkError' || value.name === 'AbortError' ||
        /failed to fetch|network\s*error|load failed|network request failed|internet connection/i.test(message)))) {
      return result('network', 'Не удалось связаться с сервисом авторизации. Проверьте подключение к интернету и попробуйте снова.');
    }
    if ((status !== undefined && status >= 500) || code === 'unexpected_failure' || code === 'email_provider_disabled') {
      return result('server', 'Сервис авторизации временно недоступен. Попробуйте позже.');
    }
    if (value.code === 'invalid_credentials' || value.code === 'email_not_confirmed' || code === 'user_not_found' ||
        status === 400 || status === 401 || status === 403 || status === 422) {
      // Do not log account-specific codes/status differences for credential failures.
      return { category: 'invalid_credentials', message: 'Неверная почта или пароль.' };
    }
    return result('unknown', 'Не удалось войти. Попробуйте ещё раз.');
  }
  // A truncated response or a confirmed hook/server failure is not proof
  // that the user's session was revoked. Do not let a gateway 401/403
  // override the transport observation during restoration.
  if (operation === 'restore') {
    if (code === 'hook_timeout' || code === 'hook_timeout_after_retry' ||
        /failed to reach hook within maximum time/i.test(message)) {
      return result('hook', 'Сервис авторизации временно недоступен. Попробуйте немного позже.');
    }
    if (response.failure) {
      const category = response.failure === 'timeout' ? 'timeout' :
        response.failure === 'cancelled' ? 'cancelled' : 'network';
      return result(category, 'Не удалось проверить сеанс. Проверьте подключение к интернету и попробуйте снова.');
    }
    if ((status !== undefined && status >= 500) || code === 'unexpected_failure') {
      return result('server', 'Сервис авторизации временно недоступен. Попробуйте позже.');
    }
  }
  if (value.name === 'AuthSessionMissingError') return result('no_session', null);
  if (['refresh_token_not_found', 'refresh_token_already_used', 'session_not_found', 'session_expired', 'bad_jwt', 'user_not_found'].some(item => item === code) ||
      (operation === 'restore' && (status === 401 || status === 403))) {
    return result('invalid_session', 'Сеанс завершился. Войдите снова с кодом из письма.');
  }
  if (status === 429 || code === 'over_email_send_rate_limit' || code === 'over_request_rate_limit') {
    // GoTrue can report the remaining seconds in the message when the header is unavailable.
    const seconds = message.match(/\bonly request this after (\d{1,6}) seconds?\b/i)?.[1];
    const retryAfter = response.retryAfterMs ?? (seconds ? Number(seconds) * 1000 : OTP_COOLDOWN_MS);
    const text = sending ? 'Слишком много запросов кода.' : 'Слишком много попыток. Подождите перед повторной попыткой.';
    return result('rate_limit', text, retryAfter);
  }
  if (code === 'otp_expired' && operation === 'verify') {
    return result('invalid_code', 'Неверный код или срок его действия истёк. Проверьте цифры или запросите новый код.');
  }
  if (code === 'otp_disabled' || code === 'signup_disabled' || code === 'email_provider_disabled') {
    const text = operation === 'register' || code !== 'otp_disabled'
      ? 'Сейчас запрос кода недоступен. Попробуйте позже.'
      : mode === 'register'
        ? 'Не удалось повторно отправить код. Если письмо уже пришло, введите полученный код. Для нового запроса вернитесь к регистрации.'
        : 'Не удалось отправить код для входа. Проверьте адрес. Если вы впервые участвуете, откройте регистрацию.';
    return result('otp_unavailable', text);
  }
  if (code === 'hook_timeout' || code === 'hook_timeout_after_retry' ||
      ((operation === 'recover' || operation === 'recovery_verify' || operation === 'recovery_save') &&
       (code === 'hook_payload_invalid_content_type' || code === 'hook_payload_over_size_limit')) || /failed to reach hook within maximum time/i.test(message)) {
    return result('hook', 'Сервис авторизации временно недоступен. Попробуйте немного позже.');
  }
  if ((status !== undefined && status >= 500) || code === 'unexpected_failure') {
    return result('server', 'Сервис авторизации временно недоступен. Попробуйте позже.');
  }
  if (response.failure === 'cancelled') return result('cancelled', null);

  const timeout = status === 408 || response.failure === 'timeout' || value.name === 'TimeoutError' || /timed? out|timeout/i.test(message);
  const network = response.failure === 'network' || value.name === 'AuthRetryableFetchError' ||
    value.name === 'NetworkError' || value.name === 'AbortError' ||
    /failed to fetch|network\s*error|load failed|network request failed|internet connection/i.test(message);
  if (status === 408 || ((status === undefined || status < 400) && (timeout || network))) {
    const text = sending ? uncertainOtpMessage : operation === 'verify'
      ? 'Не удалось проверить код. Проверьте подключение к интернету и попробуйте снова.'
      : 'Не удалось связаться с сервисом авторизации. Проверьте подключение к интернету и попробуйте снова.';
    return result(timeout ? 'timeout' : 'network', text);
  }
  if (code === 'email_address_invalid') return result('validation', 'Укажите корректный email-адрес.');
  if (code === 'email_address_not_authorized' || status === 403) {
    return result('validation', 'Этот адрес не подходит для авторизации. Проверьте корпоративную почту.');
  }
  if (code === 'validation_failed') return result('validation', 'Проверьте введённые данные и попробуйте снова.');
  const fallback: Record<AuthOperation, string> = {
    register: 'Не удалось запросить код для регистрации. Проверьте данные и попробуйте снова.',
    login: 'Не удалось запросить код для входа. Проверьте адрес и попробуйте снова.',
    resend: 'Не удалось отправить новый код. Попробуйте ещё раз.',
    verify: 'Не удалось подтвердить вход. Попробуйте ещё раз или запросите новый код.',
    restore: 'Не удалось восстановить сеанс. Попробуйте войти снова.',
    logout: 'Не удалось выйти. Попробуйте ещё раз.',
    recover: 'Не удалось подтвердить отправку ссылки.',
    recovery_verify: 'Не удалось подтвердить ссылку.',
    recovery_save: 'Не удалось подтвердить установку пароля.',
    password: 'Не удалось войти. Попробуйте ещё раз.',
  };
  return result('unknown', fallback[operation]);
}
