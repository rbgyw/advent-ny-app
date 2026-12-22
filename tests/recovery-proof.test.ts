import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Session, User } from '@supabase/supabase-js';
import { authService, RecoverySessionChangedError } from '../src/services/auth.service';

const sdk = vi.hoisted(() => ({ verifyOtp: vi.fn(), getSession: vi.fn(), updateUser: vi.fn(), resetPasswordForEmail: vi.fn(), signInWithPassword: vi.fn() }));
vi.mock('../src/lib/supabase', () => ({ supabase: { auth: sdk } }));

const user = { id: '00000000-0000-4000-8000-000000000001', email: 'audit@geropharm.com' } as User;
const session = { access_token: 'synthetic-recovery-token', user } as Session;
const password = 'aB7C@e8f';
beforeEach(() => {
  vi.resetAllMocks();
  sdk.verifyOtp.mockResolvedValue({ data: { user, session }, error: null });
  sdk.getSession.mockResolvedValue({ data: { session }, error: null });
  sdk.updateUser.mockResolvedValue({ data: { user }, error: null });
});

describe('native recovery APIs', () => {
  it('requests a link without signup or password update', async () => {
    sdk.resetPasswordForEmail.mockResolvedValue({ error: null });
    await authService.requestPassword(' AUDIT@GEROPHARM.COM ');
    expect(sdk.resetPasswordForEmail).toHaveBeenCalledExactlyOnceWith(user.email, { redirectTo: window.location.origin + '/auth/password/setup' });
    expect(sdk.updateUser).not.toHaveBeenCalled();
    expect(sdk.signInWithPassword).not.toHaveBeenCalled();
  });
  it('issues a one-use in-memory proof only after recovery succeeds', async () => {
    await expect(authService.updateRecoveryPassword({ userId: user.id, accessToken: session.access_token }, password)).rejects.toBeInstanceOf(RecoverySessionChangedError);
    const { proof } = await authService.verifyRecovery('synthetic-hash');
    expect(sdk.verifyOtp).toHaveBeenCalledExactlyOnceWith({ token_hash: 'synthetic-hash', type: 'recovery' });
    expect(proof).toBeDefined();
    await authService.updateRecoveryPassword(proof!, password);
    expect(sdk.updateUser).toHaveBeenCalledExactlyOnceWith({ password });
    await expect(authService.updateRecoveryPassword(proof!, password)).rejects.toBeInstanceOf(RecoverySessionChangedError);
  });
  it('rejects invalid recovery and a mismatched account or session', async () => {
    sdk.verifyOtp.mockResolvedValueOnce({ data: { user: null, session: null }, error: { code: 'otp_expired' } });
    expect((await authService.verifyRecovery('expired')).proof).toBeUndefined();
    const { proof } = await authService.verifyRecovery('valid');
    sdk.getSession.mockResolvedValue({ data: { session: { ...session, access_token: 'other' } }, error: null });
    await expect(authService.updateRecoveryPassword(proof!, password)).rejects.toBeInstanceOf(RecoverySessionChangedError);
    expect(sdk.updateUser).not.toHaveBeenCalled();
  });
  it('retains the proof on uncertain update and retries the same password', async () => {
    const { proof } = await authService.verifyRecovery('valid');
    sdk.updateUser.mockRejectedValueOnce(new Error('Network failed'));
    await expect(authService.updateRecoveryPassword(proof!, password)).rejects.toThrow('Network failed');
    await authService.updateRecoveryPassword(proof!, password);
    expect(sdk.updateUser.mock.calls).toEqual([[{ password }], [{ password }]]);
  });
});
