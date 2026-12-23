import { defineStore } from 'pinia';
import type { User } from '@supabase/supabase-js';
import { observeAuthResponse } from '../lib/auth-transport';
import { authService } from '../services/auth.service';
import type { RegistrationDetails, RegistrationFormData } from '../types/registration';
import { startAuthDiagnostic } from '../utils/auth-diagnostics';
import { classifyAuthError, OTP_COOLDOWN_MS, uncertainOtpMessage, type AuthMode } from '../utils/auth-errors';
import { getAuthEmailError } from '../utils/email-policy';
import { OTP_CONTEXT_TTL_MS, restoreOtpContext, saveOtpContext } from './otp-context';

type FormOperation = AuthMode | 'resend' | 'verify' | 'logout' | 'password' | 'recover' | 'recovery_verify' | 'recovery_save';
type SessionTracker = { promise?: Promise<void>; revision: number; subscribed: boolean };
const sessions = new WeakMap<object, SessionTracker>();
const SESSION_RESTORE_WAIT_MS = 12_000;

const recoveryKey = 'advent.recovery-until';
function readRecoveryDeadline() {
  try {
    const until = Number(sessionStorage.getItem(recoveryKey));
    return Number.isFinite(until) && until > Date.now() ? until : 0;
  } catch { return 0; }
}

export const useAuthStore = defineStore('auth', {
  state: () => {
    const otp = restoreOtpContext();
    return {
      user: null as User | null,
      initialized: false,
      restoring: false,
      sessionUnavailable: false,
      sessionError: null as string | null,
      otpError: otp.pending?.screen === 'form' && otp.pending.result === 'uncertain'
        ? uncertainOtpMessage : null as string | null,
      operation: null as FormOperation | null,
      passwordError: null as string | null,
      passwordLimitUntil: 0,
      emailDraft: otp.pending?.mode === 'login' ? otp.pending.email : '',
      recoveryLimitUntil: readRecoveryDeadline(),
      otp,
      registrationDraft: {
        email: otp.pending?.mode === 'register' ? otp.pending.email : '',
        fullName: '', workplace: '', consent: false,
      } as RegistrationFormData,
    };
  },

  getters: {
    isAuthenticated: state => !!state.user,
    loading: state => (state.restoring && !state.initialized) || Boolean(state.operation),
    error: state => state.otpError ?? state.sessionError,
  },

  actions: {
    setSessionUser(user: User | null) {
      const error = user ? getAuthEmailError(user.email) : null;
      this.user = error ? null : user;
      this.sessionError = error;
    },

    async initialize() {
      if (this.initialized && !this.sessionUnavailable) return;
      const tracker = sessions.get(this) ?? { revision: 0, subscribed: false };
      sessions.set(this, tracker);
      if (tracker.promise) return tracker.promise;

      let revision = tracker.revision;
      this.restoring = true;
      const request = observeAuthResponse('/user');
      const report = startAuthDiagnostic('restore', 'session', 'restoring');
      const restore = async () => {
        try {
          if (!tracker.subscribed) {
            // The SDK can emit SIGNED_IN from cached storage during startup.
            // Subscribe after it settles so getUser validates the initial session.
            await authService.waitForInitialization();
            authService.onAuthStateChange((event, current) => {
              if (event === 'INITIAL_SESSION') return;
              tracker.revision++;
              if (current?.user || this.user) {
                this.setSessionUser(current?.user ?? null);
                this.sessionUnavailable = false;
              }
            });
            tracker.subscribed = true;
          }
          revision = tracker.revision;
          const { data, error } = await authService.getCurrentUser();
          if (error) throw error;
          if (tracker.revision === revision) this.setSessionUser(data.user);
          this.sessionUnavailable = false;
        } catch (error) {
          const failure = classifyAuthError(error, 'restore', request.response);
          report(failure, request.response);
          // A response from an older getUser must not overwrite an Auth event.
          if (tracker.revision === revision || (failure.category === 'invalid_session' && !this.user && !this.sessionError)) {
            const temporary = ['network', 'timeout', 'server', 'hook', 'cancelled', 'rate_limit'].includes(failure.category);
            this.sessionUnavailable = temporary;
            if (!temporary) this.user = null;
            this.sessionError = failure.message;
          }
        } finally {
          request.finish();
          this.initialized = true;
          this.restoring = false;
        }
      };

      let timer: ReturnType<typeof setTimeout> | undefined;
      const deadline = new Promise<void>(resolve => {
        timer = setTimeout(() => {
          this.initialized = true;
          if (!this.user) {
            this.sessionUnavailable = true;
            this.sessionError = 'Проверка сеанса заняла больше времени. Попробуйте восстановить сеанс или войдите снова, если это необходимо.';
          }
          resolve();
        }, SESSION_RESTORE_WAIT_MS);
      });
      const pending = restore().finally(() => {
        clearTimeout(timer);
        tracker.promise = undefined;
      });
      // Keep the read running for a late valid session while allowing access
      // to the OTP form if SDK startup or token refresh takes longer.
      tracker.promise = Promise.race([pending, deadline]);
      return tracker.promise;
    },

    clearOtpError() {
      this.otpError = this.sessionError = null;
    },

    clearOtp() {
      this.otp.pending = null;
      this.clearOtpError();
      saveOtpContext(this.otp);
    },

    openOtp() {
      const pending = this.otp.pending;
      if (!pending || pending.screen === 'code' || this.operation) return;
      pending.screen = 'code';
      this.clearOtpError();
      saveOtpContext(this.otp);
    },

    editOtpEmail() {
      if (!this.otp.pending || this.operation) return;
      this.otp.pending.screen = 'form';
      this.clearOtpError();
      saveOtpContext(this.otp);
    },

    otpCooldownUntil(email: string) {
      return Math.max(this.otp.sendLimitUntil, this.otp.cooldowns[email.trim().toLowerCase()] ?? 0);
    },

    limitOtpSend(email: string, until: number, global = false) {
      if (global) this.otp.sendLimitUntil = Math.max(this.otp.sendLimitUntil, until);
      else {
        const now = Date.now();
        for (const [address, deadline] of Object.entries(this.otp.cooldowns)) {
          if (deadline <= now) delete this.otp.cooldowns[address];
        }
        if (until > now) this.otp.cooldowns[email] = Math.max(this.otp.cooldowns[email] ?? 0, until);
      }
    },

    async resendEmailCode(email: string) {
      return this.requestEmailCode('resend', email);
    },

    async requestEmailCode(operation: AuthMode | 'resend', input: string, details?: RegistrationDetails) {
      if (this.operation || this.isAuthenticated) return false;
      const email = input.trim().toLowerCase();
      const previous = this.otp.pending;
      if (operation === 'resend' && previous && email !== previous.email) return false;
      const validationError = getAuthEmailError(email);
      this.clearOtpError();
      if (validationError) {
        this.otpError = validationError;
        return false;
      }
      if (this.otpCooldownUntil(email) > Date.now()) return false;
      const mode = operation === 'resend' ? previous?.mode ?? 'login' : operation;

      this.operation = operation;
      this.otp.pending = {
        email, mode, result: 'sending', screen: operation === 'resend' ? 'code' : 'form',
        expiresAt: Date.now() + OTP_CONTEXT_TTL_MS,
      };
      const attempt = this.otp.pending;
      const started = Date.now();
      // Persist a provisional cooldown in case the page reloads mid-request.
      this.limitOtpSend(email, started + OTP_COOLDOWN_MS);
      saveOtpContext(this.otp);
      const request = observeAuthResponse('/otp');
      const report = startAuthDiagnostic(operation, operation === 'resend' ? 'code' : mode, operation === 'resend' ? 'resending' : 'sending');
      try {
        const result = await (operation === 'register' ? authService.register(email, details)
          : operation === 'login' ? authService.login(email) : authService.resendEmailCode(email));
        if (result.error) throw result.error;
        this.limitOtpSend(email, Date.now() + OTP_COOLDOWN_MS);
        if (this.otp.pending === attempt) {
          attempt.result = 'sent';
          attempt.screen = 'code';
        }
        return this.otp.pending === attempt;
      } catch (error) {
        const failure = classifyAuthError(error, operation, request.response, mode);
        report(failure, request.response);
        const uncertain = failure.category === 'network' || failure.category === 'timeout';
        if (failure.category === 'rate_limit') {
          delete this.otp.cooldowns[email];
          this.limitOtpSend(email, Date.now() + (failure.retryAfterMs ?? OTP_COOLDOWN_MS),
            failure.code !== 'over_email_send_rate_limit');
        } else if (uncertain || failure.category === 'server' || failure.category === 'hook') {
          this.limitOtpSend(email, Date.now() + OTP_COOLDOWN_MS);
        } else {
          delete this.otp.cooldowns[email];
        }
        if (this.otp.pending === attempt) {
          attempt.result = uncertain ? 'uncertain' : previous?.email === email && previous.result === 'sent' ? 'sent' : 'failed';
          this.otpError = failure.message;
        }
        return false;
      } finally {
        request.finish();
        saveOtpContext(this.otp);
        this.operation = null;
      }
    },

    async verifyEmailCode(email: string, token: string) {
      const rejected = { success: false, invalidCode: false };
      // A late successful Auth event can arrive while a verification form
      // is still mounted. Never send the already consumed code again.
      if (this.isAuthenticated) {
        return { success: this.user?.email?.trim().toLowerCase() === email.trim().toLowerCase(), invalidCode: false };
      }
      if (this.operation || this.otp.verifyLimitUntil > Date.now() ||
          (this.otp.pending && this.otp.pending.email !== email)) return rejected;
      this.operation = 'verify';
      this.clearOtpError();
      const attempt = this.otp.pending;
      const request = observeAuthResponse('/verify');
      const report = startAuthDiagnostic('verify', 'code', 'verifying');
      try {
        const { data, error } = await authService.verifyEmailCode(email, token);
        if (error) throw error;
        if (!data.session) throw new Error('Missing OTP session');
        const tracker = sessions.get(this);
        if (tracker) tracker.revision++;
        this.setSessionUser(data.session.user);
        this.sessionUnavailable = false;
        if (this.isAuthenticated && this.otp.pending === attempt) {
          delete this.otp.cooldowns[email];
          this.clearOtp();
        }
        return { success: this.isAuthenticated, invalidCode: false };
      } catch (error) {
        const failure = classifyAuthError(error, 'verify', request.response);
        report(failure, request.response);
        if (failure.category === 'rate_limit') {
          this.otp.verifyLimitUntil = Date.now() + (failure.retryAfterMs ?? OTP_COOLDOWN_MS);
          saveOtpContext(this.otp);
        }
        if (this.otp.pending === attempt) this.otpError = failure.message;
        return { success: false, invalidCode: this.otp.pending === attempt && failure.category === 'invalid_code' };
      } finally {
        request.finish();
        this.operation = null;
      }
    },

    async requestPassword() {
      if (this.operation || Date.now() < this.recoveryLimitUntil) return;
      const email = this.emailDraft.trim().toLowerCase();
      const error = getAuthEmailError(email);
      if (error) return { error };

      const limit = (ms = 0) => {
        this.recoveryLimitUntil = Date.now() + Math.max(60_000, ms);
        try { sessionStorage.setItem(recoveryKey, String(this.recoveryLimitUntil)); }
        catch { /* The in-memory deadline still applies. */ }
      };
      this.operation = 'recover';
      limit();
      const request = observeAuthResponse('/recover');
      const report = startAuthDiagnostic('recover', 'password', 'sending');
      try {
        const { error } = await authService.requestPassword(email);
        if (error) throw error;
        return { error: null };
      } catch (error) {
        const failure = classifyAuthError(error, 'recover', request.response);
        // Keep account-specific denials indistinguishable from acceptance.
        if (failure.code === 'user_not_found' ||
            (failure.category !== 'hook' && failure.category !== 'rate_limit' &&
             [400, 401, 403, 404, 422].includes(failure.status ?? 0))) return { error: null };
        request.response.retryAfterMs = failure.retryAfterMs ?? request.response.retryAfterMs;
        report(failure, request.response);
        if (failure.category === 'rate_limit') return { error: failure.message };
        return { error: 'Не удалось подтвердить отправку ссылки. Проверьте почту и подключение к интернету. Если письма нет, повторите запрос позже.' };
      } finally {
        limit(request.response.retryAfterMs ?? 0);
        request.finish();
        this.operation = null;
      }
    },

    async loginWithPassword(input: string, password: string) {
      if (this.operation || this.isAuthenticated || this.passwordLimitUntil > Date.now()) return false;
      const email = input.trim().toLowerCase();
      this.passwordError = getAuthEmailError(email);
      if (this.passwordError) return false;
      if (!password) {
        this.passwordError = 'Введите пароль.';
        return false;
      }

      this.operation = 'password';
      const request = observeAuthResponse('/token?grant_type=password');
      const report = startAuthDiagnostic('password', 'password', 'signing_in');
      try {
        const { data, error } = await authService.loginWithPassword(email, password);
        if (error) throw error;
        if (!data.session) throw new Error('Missing password session');
        const tracker = sessions.get(this);
        if (tracker) tracker.revision++;
        this.setSessionUser(data.session.user);
        this.sessionUnavailable = false;
        this.passwordError = this.sessionError;
        return this.isAuthenticated;
      } catch (error) {
        const failure = classifyAuthError(error, 'password', request.response);
        report(failure, request.response);
        if (failure.category === 'rate_limit') {
          this.passwordLimitUntil = Date.now() + (failure.retryAfterMs ?? 60_000);
        }
        this.passwordError = failure.message ?? 'Не удалось войти. Попробуйте ещё раз.';
        return false;
      } finally {
        request.finish();
        this.operation = null;
      }
    },

    async logout() {
      if (this.operation) return false;
      this.operation = 'logout';
      this.clearOtpError();
      const request = observeAuthResponse('/logout');
      const report = startAuthDiagnostic('logout', 'session', 'signing_out');
      try {
        const { error } = await authService.logout();
        if (error) throw error;
        this.user = null;
        this.emailDraft = '';
        this.clearOtp();
        return true;
      } catch (error) {
        const failure = classifyAuthError(error, 'logout', request.response);
        report(failure, request.response);
        this.sessionError = failure.message;
        return false;
      } finally {
        request.finish();
        this.operation = null;
      }
    },
  },
});
