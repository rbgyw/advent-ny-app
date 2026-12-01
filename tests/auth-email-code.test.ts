import { beforeEach, describe, expect, it, vi } from 'vitest';
import { authService } from '../src/services/auth.service';
import { supabase } from '../src/lib/supabase';

vi.mock('../src/lib/supabase', () => ({ supabase: { auth: { signInWithOtp: vi.fn(), verifyOtp: vi.fn() } } }));
beforeEach(() => vi.mocked(supabase.auth.signInWithOtp).mockResolvedValue({ data: { user: null, session: null }, error: null }));

describe('passwordless authentication', () => {
  it('requests registration with corporate details and no password', async () => {
    await authService.register(' Person@Geropharm.com ', { fullName: 'Имя', workplace: 'ПП Оптиков', consent: true });
    expect(supabase.auth.signInWithOtp).toHaveBeenCalledWith({
      email: 'person@geropharm.com', options: { shouldCreateUser: true, data: {
        full_name: 'Имя', workplace: 'ПП Оптиков', personal_data_consent: true,
        personal_data_consent_at: expect.any(String),
      } },
    });
  });
  it('requests login and resending without creating new accounts', async () => {
    await authService.login(' Person@Geropharm.com ');
    await authService.resendEmailCode('person@geropharm.com');
    expect(supabase.auth.signInWithOtp).toHaveBeenCalledTimes(2);
    expect(supabase.auth.signInWithOtp).toHaveBeenLastCalledWith({ email: 'person@geropharm.com', options: { shouldCreateUser: false } });
  });
  it('uses the email OTP verification flow', async () => {
    await authService.verifyEmailCode('Person@Geropharm.com', '123456');
    expect(supabase.auth.verifyOtp).toHaveBeenCalledWith({ email: 'person@geropharm.com', token: '123456', type: 'email' });
  });
  it.each([
    [' QA+Advent@GEROPHARM.COM ', 'qa+advent@geropharm.com'],
    [' TOMA.TTORA@GMAIL.COM ', 'toma.ttora@gmail.com'],
  ])('normalizes eligible address %j across all OTP operations', async (input, email) => {
    await authService.register(input);
    await authService.login(input);
    await authService.resendEmailCode(input);
    await authService.verifyEmailCode(input, '123456');
    expect(vi.mocked(supabase.auth.signInWithOtp).mock.calls).toEqual([
      [{ email, options: { shouldCreateUser: true } }],
      [{ email, options: { shouldCreateUser: false } }],
      [{ email, options: { shouldCreateUser: false } }],
    ]);
    expect(supabase.auth.verifyOtp).toHaveBeenCalledWith({ email, token: '123456', type: 'email' });
  });
  it.each([
    'qa@gmail.com', 'toma.ttora+advent@gmail.com', 'toma.ttora@gmail.com.example.org',
    'qa@geropharm.com.example.org', 'qa@sub.geropharm.com', 'qa@geropharm.ru',
  ])('blocks ineligible address %s before calling Supabase Auth', async email => {
    const message = 'Для участия в адвент-календаре необходимо использовать корпоративную почту @geropharm.com';
    await expect(authService.register(email)).rejects.toThrow(message);
    await expect(authService.login(email)).rejects.toThrow(message);
    await expect(authService.resendEmailCode(email)).rejects.toThrow(message);
    await expect(authService.verifyEmailCode(email, '123456')).rejects.toThrow(message);
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled();
    expect(supabase.auth.verifyOtp).not.toHaveBeenCalled();
  });
  it('rejects malformed email before calling Supabase Auth', async () => {
    await expect(authService.register('bad@')).rejects.toThrow('корректный');
    await expect(authService.login('bad@')).rejects.toThrow('корректный');
    await expect(authService.resendEmailCode('bad@')).rejects.toThrow('корректный');
    await expect(authService.verifyEmailCode('bad@', '123456')).rejects.toThrow('корректный');
    expect(supabase.auth.signInWithOtp).not.toHaveBeenCalled();
    expect(supabase.auth.verifyOtp).not.toHaveBeenCalled();
  });
});
