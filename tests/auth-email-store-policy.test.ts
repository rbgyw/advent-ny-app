import { createPinia, setActivePinia } from 'pinia';
import { beforeEach, expect, it, vi } from 'vitest';
import { useAuthStore } from '../src/stores/auth';
import { authService } from '../src/services/auth.service';
import type { Session, User } from '@supabase/supabase-js';

vi.mock('../src/services/auth.service', () => ({ authService: { verifyEmailCode: vi.fn() } }));
beforeEach(() => setActivePinia(createPinia()));

it.each(['gmail.com', 'yandex.ru', 'geropharm.ru'])('accepts an OTP session for %s', async domain => {
  const email = `qa@${domain}`;
  const user = { id: 'test', email } as User;
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: { user } as Session, user }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode(email, '123456')).success).toBe(true);
  expect(store.user).toEqual(user);
  expect(store.isAuthenticated).toBe(true);
});

it('rejects a malformed session identity', async () => {
  const user = { id: 'test', email: 'bad@' } as User;
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: { user } as Session, user }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode('qa@gmail.com', '123456')).success).toBe(false);
  expect(store.isAuthenticated).toBe(false);
});

it('does not accept OTP verification without a session', async () => {
  vi.mocked(authService.verifyEmailCode).mockResolvedValue({ data: { session: null, user: null }, error: null });
  const store = useAuthStore();
  expect((await store.verifyEmailCode('qa@gmail.com', '123456')).success).toBe(false);
  expect(store.isAuthenticated).toBe(false);
});
