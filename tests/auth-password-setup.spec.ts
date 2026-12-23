import { expect, test, type Page } from '@playwright/test';
import { mockBackend, userId } from './fixture';

const base = 'http://127.0.0.1:54321/auth/v1';
// Playwright resolves AUDIT_BASE_URL (including the ephemeral preview port).
function auditBaseURL(): string {
  const baseURL = test.info().project.use.baseURL;
  if (!baseURL) throw new Error('Playwright baseURL is required');
  return baseURL;
}
const email = 'audit@geropharm.com';
const tokenHash = 'pkce_' + 'a'.repeat(64);
const url = '/auth/password/setup#token_hash=' + tokenHash;
const confirm = (page: Page) => page.getByRole('button', { name: 'Подтвердить ссылку' });
const create = (page: Page) => page.getByRole('button', { name: 'Создать пароль' });
const send = (page: Page) => page.getByRole('button', { name: 'Отправить ссылку' });
const passwordOutput = (page: Page) => page.locator('.created-password');
const fillEmail = (page: Page) => page.getByLabel('Корпоративная почта', { exact: true }).fill(email);
const recoveredAccess = 'synthetic-recovered-access-token';

async function setupMocks(page: Page, authenticated = false, completed = true) {
  const backend = await mockBackend(page, { authenticated });
  if (completed) {
    backend.completed.add(1);
    backend.completed.add(4);
  }
  const session = { access_token: recoveredAccess, refresh_token: 'synthetic-recovered-refresh-token', expires_in: 3600, token_type: 'bearer', user: backend.user };
  let recover = 0, verify = 0, writes = 0, requests = 0, otpRequests = 0;
  let storedPassword = 'Original8!'; // synthetic backend state only
  let used = false;
  await page.route(/\/auth\/v1\/recover(?:\?|$)/, async route => {
    recover++;
    expect(route.request().method()).toBe('POST');
    expect(route.request().postDataJSON().email).toBe(email);
    expect(new URL(route.request().url()).searchParams.get('redirect_to')).toBe(new URL('/auth/password/setup', auditBaseURL()).href);
    await route.fulfill({ json: {} });
  });
  await page.route(`${base}/verify`, async route => {
    verify++;
    const body = route.request().postDataJSON();
    if (body.type === 'email') {
      expect(body).toMatchObject({ email, token: '736491' });
      await route.fulfill({ json: session });
      return;
    }
    const valid = body.type === 'recovery' && body.token_hash === tokenHash && !used;
    used = used || valid;
    await route.fulfill(valid ? { json: session } : { status: 403, json: { error_code: 'otp_expired', msg: 'synthetic invalid token' } });
  });
  await page.route(`${base}/user`, async route => {
    if (route.request().method() === 'PUT') {
      writes++;
      expect(route.request().headers().authorization).toBe('Bearer ' + recoveredAccess);
      storedPassword = route.request().postDataJSON().password;
    }
    await route.fulfill({ json: backend.user });
  });
  await page.route(`${base}/token?grant_type=password`, async route => {
    const body = route.request().postDataJSON();
    await route.fulfill(body.email === email && body.password === storedPassword ? { json: session } : { status: 400, json: { error_code: 'invalid_credentials' } });
  });
  await page.route(`${base}/otp`, async route => {
    otpRequests++;
    expect(route.request().postDataJSON()).toMatchObject({ email, create_user: false });
    await route.fulfill({ json: {} });
  });
  await page.route(`${base}/logout**`, route => route.fulfill({ status: 204 }));
  await page.route(`${base}/signup**`, route => { requests++; return route.abort(); });
  return { backend, session, get counts() { return { recover, verify, writes, requests }; }, get password() { return storedPassword; }, get otpRequests() { return otpRequests; } };
}

// Capture only synthetic form/transport state if a browser does not deliver a
// submission. Never log the input value, recovery URL fragment or tokens.
async function submitAndExpectAuthResponse(page: Page, endpoint: 'recover' | 'otp', button: ReturnType<typeof send>, count: () => number) {
  await page.bringToFront();
  const field = page.locator('.screen-content:not([inert])').getByRole('textbox', { name: 'Корпоративная почта', exact: true });
  await expect(field).toBeVisible();
  await field.fill(email);
  await expect(field).toHaveValue(email);
  await expect(button).toBeEnabled();
  // Fonts can still swap after the route has mounted. Stabilize the form
  // before performing the native pointer gesture, without bypassing it.
  await page.evaluate(async () => { await document.fonts.ready; });
  const events: string[] = [];
  const report = (message: import('@playwright/test').ConsoleMessage) => {
    if (message.text().startsWith('Mock auth form event:')) events.push(message.text());
  };
  page.on('console', report);
  await page.evaluate(() => {
    for (const kind of ['click', 'submit', 'invalid']) {
      document.querySelector('.auth-card form')?.addEventListener(kind, event => {
        const element = event.target as HTMLElement;
        console.log('Mock auth form event:', kind, element.tagName, element.id, Boolean(element.closest('[inert]')));
      }, { capture: true, once: true });
    }
  });
  const requests: string[] = [];
  const failed = (request: import('@playwright/test').Request) => {
    if (new URL(request.url()).pathname === '/auth/v1/' + endpoint)
      requests.push(request.method() + ' ' + request.failure()?.errorText);
  };
  page.on('requestfailed', failed);
  try {
    const [response] = await Promise.all([
      page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === new URL(base).origin && url.pathname === '/auth/v1/' + endpoint && response.request().method() === 'POST';
      }, { timeout: 20_000 }),
      button.click(),
    ]);
    expect(response.status()).toBe(200);
    expect(count()).toBe(1);
    if (endpoint === 'recover') {
      await expect(page.getByRole('status')).toContainText('Если для указанной почты', { timeout: 20_000 });
    } else {
      await expect(page.locator('#verification-digit-0')).toBeVisible({ timeout: 20_000 });
    }
  } catch (error) {
    const state = await page.evaluate(() => {
      const otp = JSON.parse(sessionStorage.getItem('advent.pending-otp') || '{}');
      const form = document.querySelector<HTMLFormElement>('.auth-card form');
      return {
        path: location.pathname,
        sessionPresent: Boolean(localStorage.getItem('sb-127-auth-token')),
        pending: otp.pending ? { result: otp.pending.result, screen: otp.pending.screen } : null,
        alert: document.querySelector('[role="alert"]')?.textContent,
        busy: form?.getAttribute('aria-busy'),
        valid: form?.checkValidity(),
        inert: Boolean(form?.closest('[inert]')),
      };
    }).catch(() => null);
    console.log('Mock auth transition diagnostic:', { endpoint, requests: count(), failed: requests, events, state });
    throw error;
  } finally {
    page.off('console', report);
    page.off('requestfailed', failed);
  }
}

async function assertNoSecrets(page: Page, secret: string) {
  expect(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage))).not.toContain(secret);
  expect(page.url()).not.toContain(secret);
}
async function logout(page: Page) {
  await page.locator('summary[aria-label="Открыть меню"]').click();
  await page.getByRole('button', { name: 'Выйти из аккаунта' }).click();
  // The auth watcher may navigate first to /auth?redirect=/calendar.
  // Wait for the explicit logout navigation and storage removal before a
  // new navigation in this context, rather than racing the logout handler.
  await expect(page).toHaveURL('/auth');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('sb-127-auth-token'))).toBeNull();
}
async function loginByPassword(page: Page, password: string) {
  await page.goto('/auth/password');
  await fillEmail(page);
  await page.getByLabel('Пароль', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page).toHaveURL('/calendar');
}

test('link request is neutral, preserves email and old password, and uses a persistent cooldown', async ({ page }) => {
  const mocks = await setupMocks(page);
  await page.clock.install();
  await page.goto('/auth');
  await fillEmail(page);
  await page.getByRole('link', { name: 'Получить пароль для входа' }).click();
  await expect(page.getByLabel('Корпоративная почта', { exact: true })).toHaveValue(email);
  expect(mocks.counts.recover).toBe(0);
  await send(page).evaluate(button => { button.click(); button.click(); });
  await expect(page.getByRole('status')).toContainText('Если для указанной почты существует аккаунт');
  expect(mocks.counts).toEqual({ recover: 1, verify: 0, writes: 0, requests: 0 });
  await expect(page.getByRole('button', { name: /Отправить повторно через/ })).toBeDisabled();
  await page.reload();
  await expect(page.getByRole('button', { name: /Отправить повторно через/ })).toBeDisabled();
  await fillEmail(page);
  await page.clock.fastForward(61_000);
  await send(page).click();
  await expect.poll(() => mocks.counts.recover).toBe(2);
  expect(mocks.password).toBe('Original8!');
  await loginByPassword(page, 'Original8!');
  expect(mocks.counts.writes).toBe(0);
});

for (const viewport of [{ width: 320, height: 740 }, { width: 1280, height: 900 }]) {
  test(`recovery in a new browser context, explicit confirmation and repeated password login (${viewport.width}px)`, async ({ page, browser }) => {
    // Request on a separate browser context. Recovery does not depend on its cookies/storage.
    const requestMocks = await setupMocks(page);
    await page.goto('/auth/password/request');
    await submitAndExpectAuthResponse(page, 'recover', send(page), () => requestMocks.counts.recover);
    expect(requestMocks.counts.recover).toBe(1);

    const context = await browser.newContext({ viewport, baseURL: auditBaseURL() });
    try {
      const other = await context.newPage();
      const mocks = await setupMocks(other);
      const logs: string[] = [];
      other.on('console', msg => logs.push(msg.text()));
      await other.addInitScript(() => {
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
          writeText: async (value: string) => { (window as unknown as { copied: string }).copied = value; },
        } });
      });
      await other.goto(url);
      await expect(confirm(other)).toBeVisible();
      await expect(other).toHaveURL('/auth/password/setup');
      expect(mocks.counts).toEqual({ recover: 0, verify: 0, writes: 0, requests: 0 });
      await assertNoSecrets(other, tokenHash);
      await confirm(other).evaluate(button => { button.click(); button.click(); });
      await expect(create(other)).toBeVisible();
      await expect(other.getByText(email, { exact: true })).toBeVisible();
      expect(mocks.counts.verify).toBe(1);
      expect(mocks.counts.writes).toBe(0);
      await expect(passwordOutput(other)).toHaveCount(0);
      await create(other).evaluate(button => { button.click(); button.click(); });
      await expect(passwordOutput(other)).toBeVisible();
      const password = (await passwordOutput(other).innerText()).trim();
      expect(password).toMatch(/^[a-zA-Z0-9!@]{8}$/);
      expect(mocks.password).toBe(password);
      expect(mocks.counts.writes).toBe(1);
      await expect(other).toHaveURL('/auth/password/setup');
      await assertNoSecrets(other, password);
      expect(await other.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
      await other.getByRole('button', { name: 'Скопировать пароль' }).click();
      await expect(other.getByText('Пароль скопирован.')).toBeVisible();
      expect(await other.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(password);
      await other.getByRole('button', { name: 'Перейти в календарь' }).click();
      await expect(other).toHaveURL('/calendar');
      await expect(passwordOutput(other)).toHaveCount(0);
      const assertCalendar = async () => {
        await expect(other).toHaveURL('/calendar');
        await expect(other.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible({ timeout: 15_000 });
        await expect(other.getByRole('region', { name: 'Календарь на 25 дней' })).toHaveAttribute('aria-busy', 'false');
        await expect.poll(() => other.evaluate(() => JSON.parse(localStorage.getItem('sb-127-auth-token') || '{}').user?.id)).toBe(userId);
        // Task 4 is the mandatory day 3; task 1 is completed but optional.
        await expect(other.getByRole('button', { name: /^День 3\./ }).locator('.calendar-completed')).toHaveCount(1);
        await expect(other.locator('.calendar-completed')).toHaveCount(1);
        expect([...mocks.backend.completed].sort((a, b) => a - b)).toEqual([1, 4]);
      };
      await assertCalendar();
      await logout(other);
      await loginByPassword(other, password);
      await assertCalendar();
      await other.reload();
      await assertCalendar();
      await logout(other);
      await loginByPassword(other, password);
      await assertCalendar();
      await logout(other);
      await other.goto('/auth');
      await expect(other).toHaveURL('/auth');
      await submitAndExpectAuthResponse(other, 'otp', other.getByRole('button', { name: 'Войти', exact: true }), () => mocks.otpRequests);
      await other.locator('#verification-digit-0').fill('736491');
      await other.getByRole('button', { name: 'Подтвердить', exact: true }).click();
      await expect(other).toHaveURL('/calendar');
      await assertCalendar();
      expect(mocks.otpRequests).toBe(1);
      expect(mocks.counts.verify).toBe(2);
      await logout(other);
      await loginByPassword(other, password);
      await assertCalendar();
      expect(mocks.counts.writes).toBe(1);
      expect(mocks.counts.requests).toBe(0);
      expect(logs.join('\n')).not.toContain(password);
      expect(logs.join('\n')).not.toContain(tokenHash);
    } finally { await context.close(); }
  });
}

test('forged URL and ordinary active session cannot set a password', async ({ page }) => {
  const mocks = await setupMocks(page, true);
  for (const part of ['', '?token_hash=' + tokenHash, '#access_token=fake&refresh_token=fake&type=recovery', '?code=fake', '#token_hash=broken']) {
    await page.goto('/auth/password/setup' + part);
    await expect(page.getByText(/Ссылка недействительна/)).toBeVisible();
    await expect(create(page)).toHaveCount(0);
    await expect(confirm(page)).toHaveCount(0);
  }
  expect(mocks.counts.writes).toBe(0);
  expect(mocks.counts.verify).toBe(0);
});

test('expired link is rejected and opening the same valid link twice cannot set a new password', async ({ page }) => {
  const mocks = await setupMocks(page);
  await page.goto('/auth/password/setup#token_hash=' + 'b'.repeat(64));
  await confirm(page).click();
  await expect(page.getByText(/Ссылка недействительна/)).toBeVisible();
  expect(mocks.counts.writes).toBe(0);
  await page.goto(url);
  await confirm(page).click();
  await create(page).click();
  await expect(passwordOutput(page)).toBeVisible();
  await page.goto('/auth/password/setup');
  await expect(page.getByText(/Ссылка недействительна/)).toBeVisible();
  await page.goto(url);
  await confirm(page).click();
  await expect(page.getByText(/Ссылка недействительна/)).toBeVisible();
  expect(mocks.counts.writes).toBe(1);
});

test('failed save keeps the exact password candidate for an explicit retry and never reveals it early', async ({ page }) => {
  const mocks = await setupMocks(page);
  const attempted: string[] = [];
  await page.route(`${base}/user`, async route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: mocks.backend.user });
    attempted.push(route.request().postDataJSON().password);
    if (attempted.length === 1) return route.abort('failed');
    return route.fulfill({ json: mocks.backend.user });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: () => Promise.reject(new Error('not available')) } });
  });
  await page.goto(url);
  await confirm(page).click();
  await create(page).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить сохранение');
  expect(attempted).toHaveLength(1);
  await expect(passwordOutput(page)).toHaveCount(0);
  await assertNoSecrets(page, attempted[0]!);
  await page.getByRole('button', { name: 'Повторить сохранение' }).click();
  await expect(passwordOutput(page)).toHaveText(attempted[0]!);
  expect(attempted).toEqual([attempted[0], attempted[0]]);
  await page.getByRole('button', { name: 'Скопировать пароль' }).click();
  await expect(page.getByRole('status')).toContainText('Выделите его и скопируйте вручную');
});

test('lost recovery save response followed by same_password confirms the already saved candidate', async ({ page }) => {
  const mocks = await setupMocks(page);
  let stored = '';
  let attempts = 0;
  const logs: string[] = [];
  page.on('console', message => logs.push(message.text()));
  await page.route(`${base}/user`, async route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: mocks.backend.user });
    expect(route.request().headers().authorization).toBe('Bearer ' + recoveredAccess);
    const submitted = route.request().postDataJSON().password;
    attempts++;
    if (attempts === 1) {
      stored = submitted; // backend committed, but the HTTP response is lost
      return route.abort('failed');
    }
    expect(submitted).toBe(stored);
    return route.fulfill({ status: 422, json: { code: 'same_password', message: 'New password should be different from the old password.' } });
  });
  await page.route(`${base}/token?grant_type=password`, async route => {
    const body = route.request().postDataJSON();
    return route.fulfill(body.email === email && body.password === stored
      ? { json: mocks.session } : { status: 400, json: { error_code: 'invalid_credentials' } });
  });
  await page.goto(url);
  await confirm(page).click();
  await create(page).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить сохранение');
  expect(attempts).toBe(1);
  await expect(passwordOutput(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Повторить сохранение' }).click();
  await expect(passwordOutput(page)).toHaveText(stored);
  expect(attempts).toBe(2);
  await assertNoSecrets(page, stored);
  await page.getByRole('button', { name: 'Перейти в календарь' }).click();
  await expect(page).toHaveURL('/calendar');
  await logout(page);
  await loginByPassword(page, stored);
  expect(attempts).toBe(2);
  expect(logs.join('\n')).not.toContain(stored);
});

test('a first save rejected with same_password requires a new recovery link', async ({ page }) => {
  const mocks = await setupMocks(page);
  await page.route(`${base}/user`, route => route.request().method() === 'PUT'
    ? route.fulfill({ status: 422, json: { code: 'same_password' } })
    : route.fulfill({ json: mocks.backend.user }));
  await page.goto(url);
  await confirm(page).click();
  await create(page).click();
  await expect(page.getByRole('alert')).toContainText('Запросите новую ссылку');
  await expect(passwordOutput(page)).toHaveCount(0);
  await expect(create(page)).toHaveCount(0);
});

test('session replacement is disclosed before verification; switched session cannot change password', async ({ page }) => {
  const mocks = await setupMocks(page, true);
  await page.goto(url);
  await expect(page.getByText(/Если в браузере открыт другой аккаунт/)).toBeVisible();
  expect(mocks.counts.verify).toBe(0);
  await confirm(page).click();
  await expect(create(page)).toBeVisible();
  // Simulate another tab replacing the persisted session between verification
  // and explicit creation. No password PUT is allowed for that bearer.
  await page.evaluate(({ session }) => {
    localStorage.setItem('sb-127-auth-token', JSON.stringify({
      ...session, access_token: 'different-account-token', expires_at: Math.floor(Date.now()/1000) + 3600,
      user: { ...session.user, id: '00000000-0000-4000-8000-000000000002', email: 'other@geropharm.com' },
    }));
  }, { session: mocks.session });
  await create(page).click();
  await expect(page.getByRole('alert')).toContainText(/Сеанс изменился|Аккаунт изменился/);
  expect(mocks.counts.writes).toBe(0);
  await expect(passwordOutput(page)).toHaveCount(0);
});

test('refresh after verifying a recovery link cannot resume password installation', async ({ page }) => {
  const mocks = await setupMocks(page);
  await page.goto(url);
  await confirm(page).click();
  await expect(create(page)).toBeVisible();
  await page.reload();
  await expect(create(page)).toHaveCount(0);
  await expect(page.getByText(/Ссылка недействительна/)).toBeVisible();
  expect(mocks.counts.writes).toBe(0);
});

test('uncertain recovery request is explained and never automatically retried', async ({ page }) => {
  await setupMocks(page);
  let attempts = 0;
  await page.route(/\/auth\/v1\/recover(?:\?|$)/, async route => { attempts++; await route.abort('failed'); });
  await page.goto('/auth/password/request');
  await fillEmail(page);
  await send(page).click();
  await expect(page.getByRole('alert')).toContainText('Не удалось подтвердить отправку ссылки');
  expect(attempts).toBe(1);
  await expect(page.getByRole('button', { name: /Отправить повторно через/ })).toBeDisabled();
});
