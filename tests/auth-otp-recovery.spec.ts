import { createServer } from 'node:http';
import { expect, test, type Page } from '@playwright/test';
import { mockBackend, userId } from './fixture';

const address = 'otp-test@geropharm.com';
const otherAddress = 'otp-other@geropharm.com';
const code = '736491';
const user = { id: userId, email: address, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
const session = { access_token: 'test-access-token', refresh_token: 'test-refresh-token', expires_in: 3600, token_type: 'bearer', user };
const fallback = 'Уже получили код? Ввести код';

const login = (page: Page) => page.getByRole('button', { name: 'Войти', exact: true });
const enterCode = (page: Page) => page.getByRole('button', { name: fallback });
const confirm = (page: Page) => page.getByRole('button', { name: 'Подтвердить', exact: true });
const firstDigit = (page: Page) => page.locator('#verification-digit-0');
const countdown = (page: Page) => page.getByRole('button', { name: /Отправить повторно через \d+ с/ });
const resend = (page: Page) => page.getByRole('button', { name: 'Отправить код повторно', exact: true });
const fillEmail = (page: Page, email = address) => page.getByLabel('Корпоративная почта', { exact: true }).fill(email);

async function fillRegistration(page: Page) {
  await page.locator('#register-name').fill('Регрессионный тест');
  await page.locator('#register-workplace').selectOption('Другое');
  await page.locator('#register-consent').check();
  await fillEmail(page);
}

async function mockVerification(page: Page, accepts = () => true, email = address) {
  await page.route('**/auth/v1/verify', async route => {
    const valid = accepts() && route.request().postDataJSON().token === code;
    expect(route.request().postDataJSON()).toMatchObject({ email, type: 'email' });
    await route.fulfill(valid ? { json: { ...session, user: { ...user, email } } }
      : { status: 403, json: { error_code: 'otp_expired', msg: 'invalid or expired test code' } });
  });
  await page.route('**/auth/v1/user', route => route.fulfill({ json: { ...user, email } }));
}

test('registers and verifies the delivered code when the server closes a successful response mid-body', async ({ page }) => {
  const deliveries: { email: string; create_user: boolean; data: Record<string, unknown> }[] = [];
  const server = createServer(async (request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? '*');
    response.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    if (request.method === 'OPTIONS') { response.writeHead(204).end(); return; }
    if (request.method !== 'POST') { response.writeHead(405).end(); return; }
    const body = [];
    for await (const chunk of request) body.push(chunk);
    // The simulated account and delivery exist before the successful response begins.
    deliveries.push(JSON.parse(Buffer.concat(body).toString()));
    response.writeHead(200, {
      'Content-Type': 'application/json',
      'Content-Length': '32',
      'Access-Control-Expose-Headers': 'sb-request-id',
      'sb-request-id': '01a232e5-2d6e-75db-b48b-6fa39942d724',
    });
    response.write('{');
    setTimeout(() => response.destroy(), 60);
  });
  await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const socket = server.address();
    if (!socket || typeof socket === 'string') throw new Error('Mock server has no TCP address');
    await mockBackend(page, { authenticated: false });
    await page.route('**/auth/v1/otp', route => route.continue({ url: `http://127.0.0.1:${socket.port}/auth/v1/otp` }));
    await mockVerification(page, () => deliveries.some(delivery => delivery.email === address));
    const details: unknown[] = [];
    page.on('console', message => {
      if (message.text().startsWith('[advent] auth')) {
        void message.args()[1]?.jsonValue().then(value => details.push(value));
      }
    });

    await page.goto('/auth?mode=register');
    await fillRegistration(page);
    await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText('Не удалось подтвердить отправку кода. Проверьте электронную почту. Если письмо уже пришло, вы можете ввести полученный код');
    await expect(page.locator('#register-name')).toHaveValue('Регрессионный тест');
    expect(deliveries).toEqual([expect.objectContaining({
      email: address, create_user: true, data: expect.objectContaining({
        full_name: 'Регрессионный тест', workplace: 'Другое', personal_data_consent: true,
      }),
    })]);
    await enterCode(page).click();
    await expect(firstDigit(page)).toBeVisible();
    await expect(page.getByText('Если письмо уже пришло, введите код подтверждения из него.')).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.reload();
    await expect(firstDigit(page)).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(countdown(page)).toBeDisabled();
    await firstDigit(page).fill(code);
    await confirm(page).click();
    await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
    expect(deliveries).toHaveLength(1);
    await expect.poll(() => details).toEqual([expect.objectContaining({ operation: 'register', category: 'network' })]);
    expect(JSON.stringify(details)).not.toMatch(/otp-test@|736491|Регрессионный тест|test-(access|refresh)-token/);
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('sends once on competing submissions, restores the countdown and resends only on request', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.clock.install();
  const requests: unknown[] = [];
  await page.route('**/auth/v1/otp', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await mockVerification(page);
  await page.goto('/auth');
  await fillEmail(page);
  await login(page).evaluate(button => {
    button.click();
    button.click();
    (button as HTMLButtonElement).form?.dispatchEvent(new Event('submit', { cancelable: true }));
  });
  await expect(firstDigit(page)).toBeVisible();
  await expect(countdown(page)).toBeDisabled();
  const supportButton = page.getByRole('button', { name: 'Написать в поддержку', exact: true });
  await expect(supportButton).toBeEnabled();
  const resendButtonBox = (await countdown(page).boundingBox())!;
  expect((await supportButton.boundingBox())!.y).toBeGreaterThanOrEqual(resendButtonBox.y + resendButtonBox.height);
  await supportButton.focus();
  await page.keyboard.press('Enter');
  const support = page.getByRole('dialog', { name: 'Поддержка' });
  await expect(support.getByRole('link', { name: 'Написать письмо' })).toHaveAttribute('href', 'mailto:support@geropharm-advent.ru');
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: () => Promise.reject(new DOMException('Denied', 'NotAllowedError')) } });
  });
  await support.getByRole('button', { name: 'Скопировать адрес' }).click();
  await expect(support.getByRole('status')).toHaveText('Скопируйте выделенный адрес вручную.');
  const supportAddress = support.getByRole('textbox', { name: 'Адрес поддержки' });
  await expect(supportAddress).toBeFocused();
  expect(await supportAddress.evaluate((input: HTMLInputElement) => input.value.slice(input.selectionStart ?? 0, input.selectionEnd ?? 0))).toBe('support@geropharm-advent.ru');
  await support.getByRole('button', { name: 'Закрыть окно поддержки' }).click();
  await expect(support).toBeHidden();
  await expect(supportButton).toBeFocused();
  expect(requests).toEqual([expect.objectContaining({ email: address, create_user: false })]);
  await page.reload();
  await expect(countdown(page)).toBeDisabled();
  expect(requests).toHaveLength(1);
  await page.clock.fastForward(61_000);
  await expect(supportButton).toBeVisible();
  await firstDigit(page).fill('111111');
  await resend(page).click();
  await expect(firstDigit(page)).toHaveValue('');
  await expect(page.getByRole('status').filter({ hasText: 'Новый код отправлен на вашу почту.' })).toBeVisible();
  expect(requests).toEqual([
    expect.objectContaining({ email: address, create_user: false }),
    expect.objectContaining({ email: address, create_user: false }),
  ]);

  await firstDigit(page).focus();
  await page.keyboard.type('111111');
  await confirm(page).click();
  await expect(page.getByRole('alert')).toContainText('Неверный код или срок его действия истёк');
  await expect(firstDigit(page)).toHaveAttribute('inputmode', 'numeric');
  await expect(firstDigit(page)).toHaveAttribute('autocomplete', 'one-time-code');
  await firstDigit(page).evaluate((input, value) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text', value);
    const paste = new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true });
    // Firefox discards clipboardData passed to a synthetic ClipboardEvent.
    if (!paste.clipboardData?.getData('text')) Object.defineProperty(paste, 'clipboardData', { value: clipboardData });
    input.dispatchEvent(paste);
  }, code);
  await expect(firstDigit(page)).toHaveValue(code[0]!);
  await confirm(page).click();
  await expect(page).toHaveURL('/calendar');
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
});

test('resends the confirmation code for an existing, unconfirmed registration', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.clock.install();
  let pendingAccount: string | undefined;
  const createUser: boolean[] = [];
  await page.route('**/auth/v1/otp', async route => {
    const request = route.request().postDataJSON();
    createUser.push(request.create_user);
    if (request.create_user) pendingAccount = request.email;
    const isPending = pendingAccount === request.email;
    await route.fulfill(isPending ? { json: {} } : { status: 422, json: { error_code: 'otp_disabled' } });
  });
  await mockVerification(page, () => pendingAccount === address && createUser.length === 2);
  await page.goto('/auth?mode=register');
  await fillRegistration(page);
  await page.getByRole('button', { name: 'Зарегистрироваться', exact: true }).click();
  await expect(firstDigit(page)).toBeVisible();
  await page.clock.fastForward(61_000);
  await resend(page).click();
  await expect(countdown(page)).toBeDisabled();
  await firstDigit(page).fill(code);
  await confirm(page).click();
  await expect(page).toHaveURL('/calendar');
  expect(createUser).toEqual([true, false]);
});

test('retains registration details on return and invalidates the previous address when edited', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  const requests: unknown[] = [];
  await page.route('**/auth/v1/otp', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ json: {} });
  });
  await mockVerification(page, () => true, otherAddress);
  await page.goto('/auth?mode=register');
  await fillRegistration(page);
  const register = page.getByRole('button', { name: 'Зарегистрироваться', exact: true });
  await register.click();
  await expect(firstDigit(page)).toBeVisible();
  await page.getByRole('button', { name: 'Вернуться к регистрации' }).click();
  await expect(page.locator('#register-name')).toHaveValue('Регрессионный тест');
  await expect(page.locator('#register-workplace')).toHaveValue('Другое');
  await expect(page.locator('#register-consent')).toBeChecked();
  await expect(enterCode(page)).toBeVisible();
  await fillEmail(page, otherAddress);
  await expect(enterCode(page)).toHaveCount(0);
  await register.click();
  await firstDigit(page).fill(code);
  await confirm(page).click();
  await expect(page).toHaveURL('/calendar');
  expect(requests).toEqual([
    expect.objectContaining({ email: address, create_user: true }),
    expect.objectContaining({ email: otherAddress, create_user: true }),
  ]);
});

for (const scenario of [
  { name: 'rate limit', status: 429, errorCode: 'over_email_send_rate_limit', message: 'Слишком много запросов кода.' },
  { name: 'otp_disabled', status: 422, errorCode: 'otp_disabled', message: 'Если вы впервые участвуете, откройте регистрацию.' },
  { name: 'server error', status: 500, errorCode: 'unexpected_failure', message: 'Сервис авторизации временно недоступен. Попробуйте позже.' },
  { name: 'hook timeout', status: 422, errorCode: 'hook_timeout', message: 'Сервис авторизации временно недоступен. Попробуйте немного позже.' },
]) {
  test(`shows a localized ${scenario.name} and keeps explicit OTP recovery`, async ({ page }) => {
    await mockBackend(page, { authenticated: false });
    await page.clock.install();
    let requests = 0;
    await page.route('**/auth/v1/otp', async route => {
      requests++;
      await route.fulfill({
        status: scenario.status,
        json: { error_code: scenario.errorCode, msg: 'technical test error' },
        headers: { 'Access-Control-Expose-Headers': 'retry-after', 'Retry-After': '90' },
      });
    });
    await page.goto('/auth');
    await fillEmail(page);
    await login(page).click();
    await expect(page.getByRole('alert')).toContainText(scenario.message);
    if (scenario.status === 429) {
      await page.clock.fastForward(61_000);
      await expect(countdown(page)).toBeDisabled();
    }
    if (scenario.errorCode === 'otp_disabled') {
      await expect(page.getByRole('button', { name: 'Нет аккаунта? Зарегистрироваться' })).toBeVisible();
    }
    await enterCode(page).click();
    await expect(firstDigit(page)).toBeVisible();
    await expect(page.getByText('Если письмо уже пришло, введите код подтверждения из него.')).toBeVisible();
    expect(requests).toBe(1);
  });
}

for (const deniedStorage of ['localStorage', 'sessionStorage'] as const) {
  test(`can verify and open the calendar when ${deniedStorage} is denied`, async ({ page }) => {
    await page.addInitScript(key => {
      Object.defineProperty(window, key, { configurable: true, get() { throw new DOMException('Storage denied', 'SecurityError'); } });
    }, deniedStorage);
    await mockBackend(page, { authenticated: false });
    await page.route('**/auth/v1/otp', route => route.fulfill({ json: {} }));
    await mockVerification(page);
    await page.goto('/auth');
    await fillEmail(page);
    await login(page).click();
    await firstDigit(page).fill(code);
    await confirm(page).click();
    await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
  });
}

test('recovers from a disconnect without automatically sending again on reconnect', async ({ page, context }) => {
  await mockBackend(page, { authenticated: false });
  let requests = 0;
  await page.route('**/auth/v1/otp', async route => {
    requests++;
    await route.abort('internetdisconnected');
  });
  await mockVerification(page);
  await page.goto('/auth');
  await fillEmail(page);
  await context.setOffline(true);
  await login(page).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить отправку кода');
  await context.setOffline(false);
  await enterCode(page).click();
  await firstDigit(page).fill(code);
  await confirm(page).click();
  await expect(page).toHaveURL('/calendar');
  // Some engines reject offline fetch before calling the route handler.
  expect(requests).toBeLessThanOrEqual(1);
});

test('an invalid stored refresh token returns to login and is removed by Supabase', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.addInitScript({ content: `
    if (!sessionStorage.getItem('seeded-stale-session')) {
      sessionStorage.setItem('seeded-stale-session', 'yes');
      localStorage.setItem('sb-127-auth-token', JSON.stringify(${JSON.stringify({ ...session, expires_at: 1 })}));
    }
  ` });
  let refreshes = 0;
  await page.route('**/auth/v1/token?grant_type=refresh_token', async route => {
    refreshes++;
    await route.fulfill({ status: 400, json: { error_code: 'refresh_token_not_found', msg: 'Refresh token not found' } });
  });
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: 'Вход' })).toBeVisible();
  expect(refreshes).toBe(1);
  expect(await page.evaluate(() => localStorage.getItem('sb-127-auth-token'))).toBeNull();
  await expect(page).toHaveURL('/auth?redirect=/calendar');
});

test('offers login while a slow session restore can still complete', async ({ page }) => {
  test.setTimeout(45_000);
  await mockBackend(page);
  let startRead!: () => void;
  let completeRead!: () => void;
  const started = new Promise<void>(resolve => { startRead = resolve; });
  const canRespond = new Promise<void>(resolve => { completeRead = resolve; });
  await page.route('**/auth/v1/user', async route => {
    startRead();
    await canRespond;
    await route.fulfill({ json: user });
  });
  let otpRequests = 0;
  await page.route('**/auth/v1/otp', async route => { otpRequests++; await route.fulfill({ json: {} }); });
  try {
    await page.goto('/calendar');
    await started;
    await expect(page).toHaveURL('/auth?redirect=/calendar', { timeout: 16_000 });
    await expect(page.getByRole('alert')).toContainText('Проверка сеанса заняла больше времени');
    await expect(login(page)).toBeVisible();
    completeRead();
    await expect(page).toHaveURL('/calendar');
    expect(otpRequests).toBe(0);
  } finally {
    completeRead();
  }
});

test('a verified session propagates to another tab and survives a reload', async ({ page, context }) => {
  await mockBackend(page, { authenticated: false });
  const otherTab = await context.newPage();
  await mockBackend(otherTab, { authenticated: false });
  await page.route('**/auth/v1/otp', route => route.fulfill({ json: {} }));
  await mockVerification(page);
  await page.goto('/auth');
  await otherTab.goto('/auth');
  await fillEmail(page);
  await login(page).click();
  await firstDigit(page).fill(code);
  await confirm(page).click();
  await expect(page).toHaveURL('/calendar');
  await expect(otherTab).toHaveURL('/calendar');
  await otherTab.bringToFront();
  await otherTab.reload();
  await expect(otherTab.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
});
