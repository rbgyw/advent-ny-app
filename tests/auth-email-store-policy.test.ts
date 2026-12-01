import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../src/stores/auth';
import { authService } from '../src/services/auth.service';
import { AuthEmailValidationError } from '../src/utils/email-policy';
import type { Session, User } from '@supabase/supabase-js';

vi.mock('../src/services/auth.service', () => ({ authService: {
  waitForInitialization: vi.fn(), getCurrentUser: vi.fn(), onAuthStateChange: vi.fn(), verifyEmailCode: vi.fn(), resendEmailCode: vi.fn(),
} }));
beforeEach(() => setActivePinia(createPinia()));

const corporateEmail = 'qa@geropharm.com';
const disallowedEmail = 'qa@gmail.com';
const policyMessage = 'Для участия в адвент-календаре необходимо использовать корпоративную почту @geropharm.com';

it.each([corporateEmail, 'toma.ttora@gmail.com'])('accepts an OTP session for %s', async email => {
  const user = { id: 'test', email } as User;
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: { user } as Session, user }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode(email, '123456')).success).toBe(true);
  expect(store.user).toEqual(user);
  expect(store.isAuthenticated).toBe(true);
});

it.each([[disallowedEmail, policyMessage], ['bad@', 'Укажите корректный email-адрес.']])('rejects a session claiming %s', async (email, message) => {
  const user = { id: 'test', email } as User;
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: { user } as Session, user }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode(corporateEmail, '123456')).success).toBe(false);
  expect(store.isAuthenticated).toBe(false);
  expect(store.error).toBe(message);
});

it('does not accept OTP verification without a session', async () => {
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: null, user: null }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode(corporateEmail, '123456')).success).toBe(false);
  expect(store.isAuthenticated).toBe(false);
});

it('shows the policy message for a pending OTP for a disallowed address', async () => {
  const error = new AuthEmailValidationError(policyMessage);
  vi.mocked(authService.verifyEmailCode).mockRejectedValueOnce(error);
  vi.mocked(authService.resendEmailCode).mockRejectedValueOnce(error);
  const store = useAuthStore();
  expect(await store.verifyEmailCode(disallowedEmail, '123456')).toEqual({ success: false, invalidCode: false });
  expect(store.error).toBe(policyMessage);
  expect(await store.resendEmailCode(disallowedEmail)).toBe(false);
  expect(store.error).toBe(policyMessage);
});

it('filters restored sessions and Auth state changes by the same policy', async () => {
  const disallowed = { id: 'old-user', email: disallowedEmail } as User;
  const allowed = { id: 'employee', email: corporateEmail } as User;
  vi.mocked(authService.getCurrentUser).mockResolvedValueOnce({ data: { user: disallowed }, error: null });
  const store = useAuthStore();
  await store.initialize();
  expect(store.isAuthenticated).toBe(false);
  expect(store.error).toBe(policyMessage);

  const authChanged = vi.mocked(authService.onAuthStateChange).mock.calls[0]![0];
  authChanged('INITIAL_SESSION', { user: allowed } as Session);
  expect(store.isAuthenticated).toBe(false);
  authChanged('SIGNED_IN', { user: allowed } as Session);
  expect(store.user).toEqual(allowed);
  authChanged('TOKEN_REFRESHED', { user: disallowed } as Session);
  expect(store.isAuthenticated).toBe(false);
  expect(store.error).toBe(policyMessage);
});
