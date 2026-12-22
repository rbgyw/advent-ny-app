import { expect, test, type Page } from '@playwright/test';
import { mockBackend, userId } from './fixture';

const base = 'http://127.0.0.1:54321/auth/v1';
const email = 'audit@geropharm.com';
const password = 'Synthetic-password-42';
const code = '736491';
const signIn = (page: Page) => page.getByRole('button', { name: 'Войти', exact: true });
const fillPassword = async (page: Page, value = password) => {
  await page.getByLabel('Корпоративная почта', { exact: true }).fill(email);
  await page.getByLabel('Пароль', { exact: true }).fill(value);
};

for (const viewport of [{ width: 320, height: 740 }, { width: 1280, height: 900 }]) {
  test(`switches forms without authentication requests and fits ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await mockBackend(page, { authenticated: false });
    let calls = 0;
    await page.route(/\/auth\/v1\/(otp|verify|token)(?:\?|$)/, async route => { calls++; await route.abort(); });
    await page.goto('/auth');
    await page.getByLabel('Корпоративная почта', { exact: true }).fill(email);
    await page.getByRole('link', { name: 'Войти по паролю' }).click();
    await expect(page).toHaveURL('/auth/password');
    await expect(page.getByLabel('Корпоративная почта', { exact: true })).toHaveValue(email);
    await fillPassword(page);
    const field = page.getByLabel('Пароль', { exact: true });
    await page.getByRole('button', { name: 'Показать пароль' }).click();
    await expect(field).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Скрыть пароль' }).click();
    await expect(field).toHaveAttribute('type', 'password');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await page.getByRole('link', { name: 'Войти по коду из письма' }).click();
    await expect(page).toHaveURL('/auth');
    await expect(page.getByLabel('Корпоративная почта', { exact: true })).toHaveValue(email);
    await page.getByRole('link', { name: 'Войти по паролю' }).click();
    await expect(field).toHaveValue('');
    expect(calls).toBe(0);
  });
}

test('password → reload → logout → OTP → logout → same password, with the same mocked account and progress', async ({ page }) => {
  const backend = await mockBackend(page, { authenticated: false });
  backend.completed.add(1);
  backend.completed.add(4);
  const session = { access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer', user: backend.user };
  const methods: string[] = [];
  const loginBodies: unknown[] = [];
  await page.route(`${base}/token?grant_type=password`, async route => {
    const body = route.request().postDataJSON();
    loginBodies.push(body);
    methods.push('password');
    await route.fulfill(body.email === email && body.password === password ? { json: session } : { status: 400, json: { error_code: 'invalid_credentials' } });
  });
  await page.route(`${base}/otp`, async route => {
    methods.push('otp');
    expect(route.request().postDataJSON()).toMatchObject({ email, create_user: false });
    await route.fulfill({ json: {} });
  });
  await page.route(`${base}/verify`, async route => {
    methods.push('verify');
    expect(route.request().postDataJSON()).toMatchObject({ email, token: code });
    await route.fulfill({ json: session });
  });
  await page.route(`${base}/logout**`, route => route.fulfill({ status: 204 }));
  let completedCount: number | undefined;
  const assertCalendar = async () => {
    await expect(page).toHaveURL('/calendar');
    await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('sb-127-auth-token') || '{}').user?.id)).toBe(userId);
    const markers = page.locator('.calendar-completed');
    await expect.poll(() => markers.count()).toBeGreaterThan(0);
    completedCount ??= await markers.count();
    await expect(markers).toHaveCount(completedCount);
    expect(backend.completed.size).toBe(2);
  };
  const logout = async () => {
    await page.locator('summary[aria-label="Открыть меню"]').click();
    await page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
    await expect(page).toHaveURL(/\/auth(?:\?|$)/);
    await expect.poll(() => page.evaluate(() => localStorage.getItem('sb-127-auth-token'))).toBeNull();
  };
  await page.goto('/auth/password');
  await fillPassword(page);
  await signIn(page).evaluate(button => { button.click(); button.click(); (button as HTMLButtonElement).form?.dispatchEvent(new Event('submit', { cancelable: true })); });
  await assertCalendar();
  await page.reload();
  await assertCalendar();
  expect(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toContain(password);
  await logout();
  await page.getByLabel('Корпоративная почта', { exact: true }).fill(email);
  await signIn(page).click();
  await page.locator('#verification-digit-0').fill(code);
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await assertCalendar();
  await logout();
  await page.getByRole('link', { name: 'Войти по паролю' }).click();
  await fillPassword(page);
  await signIn(page).click();
  await assertCalendar();
  expect(methods).toEqual(['password', 'otp', 'verify', 'password']);
  expect(loginBodies).toHaveLength(2);
});

for (const scenario of [
  { status: 400, code: 'invalid_credentials', text: 'Неверная почта или пароль.' },
  { status: 400, code: 'user_not_found', text: 'Неверная почта или пароль.' },
  { status: 429, code: 'over_request_rate_limit', text: 'Слишком много попыток.' },
  { status: 503, code: 'unexpected_failure', text: 'Сервис авторизации временно недоступен.' },
  { status: 422, code: 'hook_timeout', text: 'Сервис авторизации временно недоступен.' },
]) {
  test(`handles password ${scenario.code} without automatic retry`, async ({ page }) => {
    await mockBackend(page, { authenticated: false });
    let attempts = 0, other = 0;
    await page.route(/\/auth\/v1\/(otp|signup|verify)(?:\?|$)/, async route => { other++; await route.abort(); });
    await page.route(`${base}/token?grant_type=password`, async route => {
      attempts++;
      await route.fulfill({ status: scenario.status, json: { error_code: scenario.code, msg: 'synthetic error' } });
    });
    await page.goto('/auth/password');
    await fillPassword(page, 'incorrect');
    await signIn(page).click();
    await expect(page.getByRole('alert')).toContainText(scenario.text);
    await expect(page).toHaveURL('/auth/password');
    expect(attempts).toBe(1);
    expect(other).toBe(0);
  });
}

test('handles a disconnected request without automatic retries', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  let attempts = 0;
  await page.route(`${base}/token?grant_type=password`, async route => { attempts++; await route.abort('failed'); });
  await page.goto('/auth/password');
  await fillPassword(page);
  await signIn(page).click();
  await expect(page.getByRole('alert')).toContainText('Проверьте подключение к интернету');
  expect(attempts).toBe(1);
});

test('handles timeout without a second password request', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.clock.install();
  let attempts = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route(`${base}/token?grant_type=password`, async route => {
    attempts++;
    await pending;
    await route.abort().catch(() => {});
  });
  try {
    await page.goto('/auth/password');
    await fillPassword(page);
    await signIn(page).click();
    await expect.poll(() => attempts).toBe(1);
    await page.clock.fastForward(15_100);
    await expect(page.getByRole('alert')).toContainText('Время ожидания ответа истекло');
    expect(attempts).toBe(1);
  } finally { release(); }
});
