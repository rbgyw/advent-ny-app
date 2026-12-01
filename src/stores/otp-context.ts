import type { AuthMode } from '../utils/auth-errors';
import { getEmailError } from '../utils/email-policy';

const pendingKey = 'advent.pending-otp';
const legacyKey = 'advent.pending-confirmation-email';
export const OTP_CONTEXT_TTL_MS = 24 * 60 * 60 * 1000;

export interface PendingOtp {
  email: string;
  mode: AuthMode;
  result: 'sending' | 'sent' | 'uncertain' | 'failed';
  screen: 'form' | 'code';
  expiresAt: number;
}

export interface OtpContext {
  pending: PendingOtp | null;
  cooldowns: Record<string, number>;
  sendLimitUntil: number;
  verifyLimitUntil: number;
}

function activeDeadline(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value > Date.now() ? value : 0;
}

export function restoreOtpContext(): OtpContext {
  const context: OtpContext = { pending: null, cooldowns: {}, sendLimitUntil: 0, verifyLimitUntil: 0 };
  try {
    const raw = window.sessionStorage.getItem(pendingKey);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<OtpContext> | null;
      if (!saved) return context;
      const pending = saved.pending;
      if (pending && !getEmailError(pending.email) && activeDeadline(pending.expiresAt) &&
          (pending.mode === 'login' || pending.mode === 'register') &&
          ['sending', 'sent', 'uncertain', 'failed'].includes(pending.result) &&
          (pending.screen === 'form' || pending.screen === 'code')) {
        context.pending = {
          email: pending.email.trim().toLowerCase(), mode: pending.mode, screen: pending.screen,
          result: pending.result === 'sending' ? 'uncertain' : pending.result, expiresAt: pending.expiresAt,
        };
      }
      for (const [email, until] of Object.entries(saved.cooldowns ?? {})) {
        if (!getEmailError(email) && activeDeadline(until)) context.cooldowns[email] = until;
      }
      context.sendLimitUntil = activeDeadline(saved.sendLimitUntil);
      context.verifyLimitUntil = activeDeadline(saved.verifyLimitUntil);
    } else {
      const legacyEmail = window.sessionStorage.getItem(legacyKey);
      if (legacyEmail && !getEmailError(legacyEmail)) {
        context.pending = {
          email: legacyEmail.trim().toLowerCase(), mode: new URLSearchParams(window.location.search).get('mode') === 'register' ? 'register' : 'login', result: 'sent', screen: 'code',
          expiresAt: Date.now() + OTP_CONTEXT_TTL_MS,
        };
      }
    }
  } catch { /* The current tab can continue without persistent storage. */ }
  return context;
}

export function saveOtpContext(context: OtpContext) {
  try {
    window.sessionStorage.setItem(pendingKey, JSON.stringify(context));
    window.sessionStorage.removeItem(legacyKey);
  } catch { /* The current tab can continue without persistent storage. */ }
}
