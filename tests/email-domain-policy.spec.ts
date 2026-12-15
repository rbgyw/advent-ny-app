import { expect, test } from '@playwright/test';
import { mockBackend, userId } from './fixture';

// These browser scenarios intercept all Supabase Auth and mail requests.
const externalEmail = 'qa@example.org';
const exceptionEmail = 'toma.ttora@gmail.com';
const policyMessage = 'Для участия в адвент-календаре необходимо использовать корпоративную почту @geropharm.com';

for (const email of ['qa@geropharm.com', exceptionEmail, 'bokich.nik@gmail.com']) {
  test.describe(email, () => {
    for (const mode of ['login', 'register'] as const) {
      test(`${mode} requires and verifies an email OTP`, async ({ page }) => {
        const user = { id: userId, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {} };
        await mockBackend(page, { authenticated: false });
        const otp: Record<string, unknown>[] = [];
        await page.route('**/auth/v1/otp*', async route => {
          otp.push(route.request().postDataJSON());
          await route.fulfill({ json: {} });
        });
        await page.route('**/auth/v1/verify', async route => {
          expect(route.request().postDataJSON()).toMatchObject({ email, token: '123456', type: 'email' });
          await route.fulfill({ json: {
            access_token: 'local-audit-token', refresh_token: 'local-refresh-token', expires_in: 3600, token_type: 'bearer', user,
          } });
        });
        await page.route('**/auth/v1/user', route => route.fulfill({ json: user }));
        await page.goto(`/auth?mode=${mode}`);
        if (mode === 'register') {
          await page.locator('#register-name').fill('Тестовый пользователь');
          await page.locator('#register-workplace').selectOption('Другое');
          await page.locator('#register-consent').check();
        }
        await page.getByLabel('Корпоративная почта', { exact: true }).fill(email);
        await page.getByRole('button', { name: mode === 'register' ? 'Зарегистрироваться' : 'Войти', exact: true }).click();
        await expect(page.locator('#verification-digit-0')).toBeVisible();
        await expect(page).toHaveURL(/\/auth\?mode=/);
        expect(otp).toHaveLength(1);
        expect(otp[0]).toMatchObject({ email, create_user: mode === 'register' });
        await page.locator('#verification-digit-0').fill('123456');
        await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
        await expect(page).toHaveURL(/\/calendar$/);
        await page.reload();
        await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible();
        await expect(page).toHaveURL(/\/calendar$/);
      });
    }
  });
}

test('blocks email login and a pending OTP for a prohibited address', async ({ page }) => {
  const backend = await mockBackend(page, { authenticated: false });
  await page.goto('/auth');
  await page.getByLabel('Корпоративная почта').fill('qa@gmail.com');
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(policyMessage);

  await page.evaluate(() => sessionStorage.setItem('advent.pending-confirmation-email', 'qa@gmail.com'));
  await page.reload();
  await page.getByRole('button', { name: 'Отправить код повторно' }).click();
  await expect(page.getByRole('alert')).toHaveText(policyMessage);
  await page.locator('#verification-digit-0').fill('123456');
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText(policyMessage);
  expect(backend.calls).not.toContain('/auth/v1/otp');
  expect(backend.calls).not.toContain('/auth/v1/verify');
});

test('rejects a restored account when Supabase reports a prohibited address', async ({ page }) => {
  const backend = await mockBackend(page);
  await page.route('**/auth/v1/user', route => route.fulfill({ json: { id: userId, email: 'qa@gmail.com' } }));
  await page.goto('/calendar');
  await expect(page).toHaveURL('/auth?redirect=/calendar');
  await expect(page.getByRole('alert')).toHaveText(policyMessage);
  expect(backend.calls).not.toContain('/rest/v1/user_tasks');
});

test('leaves the calendar if the active Auth session changes to a prohibited account', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/calendar');
  await expect(page.getByRole('heading', { name: 'Новогодний адвент' })).toBeVisible();
  await page.evaluate(() => {
    const channel = new BroadcastChannel('sb-127-auth-token');
    channel.postMessage({ event: 'TOKEN_REFRESHED', session: { user: { email: 'qa@gmail.com' } } });
    channel.close();
  });
  await expect(page).toHaveURL('/auth?redirect=/calendar');
  await expect(page.getByRole('alert')).toHaveText(policyMessage);
});

test('future letter uses only the confirmed account address and atomic RPC', async ({ page }) => {
  const backend = await mockBackend(page);
  const accountEmail = exceptionEmail;
  const due = '2027-11-27T12:00:00Z';
  const metadata = { letter_id: 'letter-1', deliver_on: due, scheduled: true };
  const submissions: Record<string, unknown>[] = [];
  await page.route('**/auth/v1/user', route => route.fulfill({ json: {
    id: userId, email: accountEmail, email_confirmed_at: '2026-01-01T00:00:00Z',
    aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z',
  } }));
  await page.route('**/rest/v1/rpc/submit_future_letter', async route => {
    submissions.push(route.request().postDataJSON());
    backend.completed.add(16); backend.responses[16] = metadata;
    await route.fulfill({ json: { letter_id: 'letter-1', task_id: 16, status: 'completed', due_at: due,
      already_submitted: false, completed_at: '2026-11-27T12:00:00Z', response: metadata } });
  });
  await page.goto('/task/16');
  await expect(page.locator('input[type=email]')).toHaveValue(accountEmail);
  await expect(page.locator('input[type=email]')).toHaveAttribute('readonly', '');
  await page.locator('textarea').fill('Тестовое письмо в будущее');
  await page.getByRole('button', { name: 'Отправить в будущее', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(submissions).toEqual([{ p_body: 'Тестовое письмо в будущее' }]);
  expect(backend.responses[16]).toEqual(metadata);
  expect(backend.calls.some(path => path.endsWith('/save_task_progress'))).toBe(false);
  await page.reload();
  await expect(page.getByText('Письмо сохранено.', { exact: true })).toBeVisible();
  await expect(page.locator('.future-form')).not.toContainText(/Запланированная отправка|27 ноября|МСК/);
});

test('gratitude validates an external recipient with a mocked Edge Function', async ({ page }) => {
  await mockBackend(page);
  const sends: Record<string, unknown>[] = [];
  await page.route('**/functions/v1/send-gratitude', async route => {
    sends.push(route.request().postDataJSON());
    await route.fulfill({ json: { sent: true } });
  });
  await page.goto('/task/8');
  await page.getByLabel('От кого', { exact: true }).fill('Тестовый автор');
  await page.getByLabel('Кому', { exact: true }).fill(externalEmail);
  await page.getByLabel('Ваша благодарность').fill('Спасибо за помощь!');
  await page.getByRole('button', { name: 'Отправить благодарность', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  expect(sends).toHaveLength(1);
  expect(sends[0]).toMatchObject({ recipient: externalEmail, taskId: 8 });
  expect(sends[0]?.requestId).toBeTruthy();
});
