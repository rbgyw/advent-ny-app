import type { AuthResponseInfo } from '../lib/auth-transport';
import type { AuthFailure, AuthOperation } from './auth-errors';

export type AuthStage = 'login' | 'register' | 'code' | 'session' | 'password';
export type AuthFormState = 'sending' | 'resending' | 'verifying' | 'restoring' | 'signing_out' | 'signing_in' | 'saving';
let fallbackId = 0;

function browserInfo() {
  const ua = navigator.userAgent;
  const browser = /Edg(?:A|iOS)?\//.test(ua) ? 'Edge'
    : /YaBrowser\//.test(ua) ? 'Yandex'
    : /(?:Firefox|FxiOS)\//.test(ua) ? 'Firefox'
    : /(?:Chrome|CriOS)\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari' : 'other';
  const os = /Android/.test(ua) ? 'Android'
    : /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1) ? 'iOS'
    : /Windows/.test(ua) ? 'Windows'
    : /Macintosh/.test(ua) ? 'macOS'
    : /Linux/.test(ua) ? 'Linux' : 'other';
  return { browser, os };
}

export function startAuthDiagnostic(operation: AuthOperation, stage: AuthStage, formState: AuthFormState) {
  const start = Date.now();
  return (error: AuthFailure, response: AuthResponseInfo = {}) => {
    if (error.category === 'no_session' || error.category === 'cancelled') return;
    try {
      const timestamp = Date.now();
      const correlationId = globalThis.crypto?.randomUUID?.() ??
        `${start.toString(36)}-${(++fallbackId).toString(36)}-${Math.random().toString(36).slice(2)}`;
      console.warn('[advent] auth', {
        correlationId,
        timestamp: new Date(timestamp).toISOString(),
        build: import.meta.env.VITE_BUILD_VERSION ?? 'local',
        operation, stage, formState,
        ...browserInfo(),
        durationMs: Math.max(0, timestamp - start),
        status: error.status,
        code: error.code,
        category: error.category,
        online: navigator.onLine,
        requestId: response.requestId,
      });
    } catch { /* Diagnostics are optional. */ }
  };
}
