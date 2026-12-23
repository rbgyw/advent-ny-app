import { test, expect } from '@playwright/test';
import { mockBackend, userId } from './fixture';

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jAE0AAAAASUVORK5CYII=', 'base64');

test('verification handles an invalid code and then restores an authenticated calendar', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.addInitScript(() => sessionStorage.setItem('advent.pending-confirmation-email', 'audit@geropharm.com'));
  let invalid = true;
  await page.route('**/auth/v1/verify', async route => {
    expect(route.request().postDataJSON().token).toBe('123456');
    await route.fulfill(invalid ? { status: 403, json: { code: 'otp_expired', msg: 'Invalid code' } } : { json: {
      access_token: 'local-audit-token', refresh_token: 'local-refresh-token', expires_in: 3600, token_type: 'bearer',
      user: { id: userId, email: 'audit@geropharm.com', aud: 'authenticated', app_metadata: {}, user_metadata: {} },
    } });
  });
  await page.goto('/auth'); await page.locator('#verification-digit-0').fill('123456');
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click(); await expect(page.getByRole('alert')).toBeVisible();
  invalid = false; await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/); await expect(page.locator('.calendar-window').nth(0)).toBeEnabled();
});
test('invalid attachments are rejected before reserving storage or sending a file', async ({ page }) => {
  const backend = await mockBackend(page, { genericTasks: true }); await page.goto('/task/17');
  const input = page.locator('input[type=file][multiple]'); await expect(input).toBeEnabled();
  await input.setInputFiles({ name: 'invalid.pdf', mimeType: 'application/pdf', buffer: Buffer.from('invalid') });
  await expect(page.getByRole('alert')).toContainText('Выберите фотографию');
  expect(backend.calls.some(path => /reserve_task_attachment|storage/.test(path))).toBe(false);
});

test('photo actions attach, replace and remove a photo with a temporary confirmation', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
  await mockBackend(page);
  type Photo = { id: string; task_id: number; file_name: string; mime_type: string; file_size: number; storage_path: string };
  let photo: Photo | undefined;
  let reserved: Photo | undefined;
  let nextId = 0;
  await page.route('**/rest/v1/attachments?*', route => route.fulfill({ json: photo ? [photo] : [] }));
  await page.route('**/rest/v1/rpc/*attachment*', async route => {
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    const request = route.request().postDataJSON();
    if (name === 'reserve_task_attachment' || name === 'reserve_attachment_replacement') {
      if (name === 'reserve_attachment_replacement') expect(request.p_attachment_id).toBe(photo?.id);
      const id = String(++nextId);
      reserved = { id, task_id: 3, file_name: request.p_file_name, mime_type: request.p_mime_type, file_size: request.p_file_size, storage_path: `audit/${id}.png` };
      await route.fulfill({ json: { attachment_id: id, storage_path: reserved.storage_path } });
    } else if (name === 'confirm_task_attachment') {
      expect(request.p_attachment_id).toBe(reserved?.id);
      photo = reserved;
      await route.fulfill({ json: true });
    } else if (name === 'delete_task_attachment') {
      expect(request.p_attachment_id).toBe(photo?.id);
      photo = undefined;
      await route.fulfill({ json: true });
    } else await route.fallback();
  });
  await page.route('**/storage/v1/object/**', route => route.request().method() === 'GET'
    ? route.fulfill({ body: png, contentType: 'image/png' })
    : route.fulfill({ json: { Key: reserved?.storage_path } }));
  await page.setViewportSize({ width: 320, height: 720 });
  await page.goto('/task/4');

  async function pick(button: string, name: string) {
    const chooser = page.waitForEvent('filechooser');
    await page.getByRole('button', { name: button, exact: true }).click();
    await (await chooser).setFiles({ name, mimeType: 'image/png', buffer: png });
  }

  await pick('Прикрепить фотографии', 'photo.png');
  await expect(page.getByRole('img', { name: 'photo.png' })).toBeVisible();
  await pick('Заменить фото', 'new-photo.png');
  await expect(page.getByRole('img', { name: 'new-photo.png' })).toBeVisible();
  await page.getByRole('button', { name: 'Удалить фото' }).click();
  const removed = page.getByText('Фотография удалена.', { exact: true });
  await expect(removed).toBeVisible();
  await expect(page.getByRole('img', { name: 'new-photo.png' })).toHaveCount(0);
  await expect(removed).toHaveCount(0, { timeout: 6500 });
});

test('submitting the repeat photo earns the calendar check from the server', async ({ page }) => {
  const backend = await mockBackend(page);
  const photo = {
    id: '00000000-0000-4000-8000-000000000017',
    task_id: 17, file_name: 'repeat.png', mime_type: 'image/png', file_size: png.length,
    storage_path: 'audit/repeat.png',
  };
  await page.route('**/rest/v1/attachments?*', route => route.fulfill({ json: [photo] }));
  await page.route('**/storage/v1/object/**', route => route.fulfill({ body: png, contentType: 'image/png' }));

  await page.goto('/task/17');
  await page.getByRole('button', { name: 'Сделать фото', exact: true }).click();
  await expect(page.getByRole('img', { name: 'repeat.png' })).toBeVisible();
  const save = page.waitForRequest('**/rest/v1/rpc/save_task_progress');
  await page.getByRole('button', { name: 'Отправить', exact: true }).click();
  expect((await save).postDataJSON()).toMatchObject({
    p_task_id: 17,
    p_complete: true,
    p_response: { attachment_id: photo.id, reference_id: expect.stringMatching(/^photo-\d+$/) },
  });
  await expect(page.getByRole('heading', { name: 'Задание выполнено', exact: true })).toBeVisible();
  expect(backend.completed.has(17)).toBe(true);

  await page.getByRole('article').getByRole('button', { name: 'К календарю', exact: true }).click();
  const window = page.locator('.calendar-window').nth(16);
  await expect(window).toHaveAccessibleName(/Выполнено/);
  await expect(window.locator('.calendar-completed')).toHaveCount(1);
  await expect(window.locator('.calendar-review')).toHaveCount(0);
});

test('a memory can be submitted while optional photos load or the upload is denied', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-05T12:00:00Z'));
  const backend = await mockBackend(page);
  let releaseInitial!: () => void;
  let releaseRefresh!: () => void;
  const initial = new Promise<void>(resolve => { releaseInitial = resolve; });
  const refresh = new Promise<void>(resolve => { releaseRefresh = resolve; });
  let reads = 0;
  await page.route('**/rest/v1/attachments?*', async route => {
    await (++reads === 1 ? initial : refresh);
    await route.fulfill({ json: [] });
  });
  await page.route('**/rest/v1/rpc/reserve_task_attachment', route => route.fulfill({
    status: 400, json: { code: 'P0001', message: 'Task is not available for upload' },
  }));

  try {
    await page.goto('/task/4');
    const submit = page.getByRole('button', { name: 'Поделиться воспоминанием', exact: true });
    await expect(submit).toBeEnabled();
    await page.locator('#memory-answer').fill('Наше воспоминание');
    await page.locator('#memory-author').fill('Тестовый автор');
    releaseInitial();

    const input = page.locator('input[type=file][multiple]');
    await expect(input).toBeEnabled();
    await input.setInputFiles({ name: 'photo.png', mimeType: 'image/png', buffer: png });
    await expect(page.getByRole('alert')).toHaveText('Не удалось прикрепить фото. Историю можно отправить без фотографии.');
    await expect(submit).toBeEnabled();
    await submit.click();
    await expect(page.getByRole('dialog')).toBeVisible();
    expect(backend.responses[3]).toEqual({ text: 'Наше воспоминание', author: 'Тестовый автор' });
  } finally {
    releaseInitial();
    releaseRefresh();
  }
});


for (const scenario of [
  { position: 4, taskId: 3, date: '2026-12-05' },
  { position: 17, taskId: 17, date: '2026-12-23' },
]) {
  test(`a failed photo upload can be retried without another reservation or file chooser (day ${scenario.position})`, async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${scenario.date}T12:00:00Z`));
    const backend = await mockBackend(page);
    const photo = {
      id: '00000000-0000-4000-8000-000000000033',
      task_id: scenario.taskId, file_name: 'retry.png', mime_type: 'image/png', file_size: png.length,
      storage_path: 'audit/retry.png',
    };
    let reserves = 0, uploads = 0, confirms = 0;
    let stored = false, ready = false;
    await page.route('**/rest/v1/attachments?*', route => route.fulfill({ json: ready ? [photo] : [] }));
    await page.route('**/rest/v1/rpc/reserve_task_attachment', route => {
      reserves++;
      expect(route.request().postDataJSON()).toMatchObject({ p_task_id: scenario.taskId, p_file_name: photo.file_name });
      return route.fulfill({ json: { attachment_id: photo.id, storage_path: photo.storage_path, expires_at: `${scenario.date}T12:15:00Z` } });
    });
    await page.route('**/rest/v1/rpc/confirm_task_attachment', route => {
      confirms++;
      expect(stored).toBe(true);
      expect(route.request().postDataJSON().p_attachment_id).toBe(photo.id);
      ready = true;
      return route.fulfill({ json: true });
    });
    await page.route('**/storage/v1/object/**', route => {
      if (route.request().method() === 'GET') return stored
        ? route.fulfill({ body: png, contentType: 'image/png' })
        : route.fulfill({ status: 404, json: { statusCode: '404', message: 'Object not found' } });
      expect(new URL(route.request().url()).pathname).toContain(photo.storage_path);
      expect(route.request().headers()['x-upsert']).toBe('false');
      uploads++;
      if (uploads === 1) return route.abort('failed');
      stored = true;
      return route.fulfill({ json: { Key: photo.storage_path } });
    });
    await page.goto(`/task/${scenario.position}`);
    if (scenario.taskId === 17) await page.getByRole('button', { name: 'Сделать фото', exact: true }).click();
    const input = page.getByRole('region', { name: 'Фотографии' }).locator('input[type=file]').first();
    await expect(input).toBeEnabled();
    await input.setInputFiles({ name: photo.file_name, mimeType: photo.mime_type, buffer: png });
    const retry = page.getByRole('button', { name: 'Повторить загрузку', exact: true });
    await expect(retry).toBeEnabled({ timeout: 20_000 });
    expect(reserves).toBe(1);
    expect(confirms).toBe(0);
    await retry.click();
    await expect(page.getByRole('img', { name: photo.file_name })).toBeVisible({ timeout: 20_000 });
    expect(reserves).toBe(1);
    expect(uploads).toBe(2);
    expect(confirms).toBe(1);
    await expect(retry).toHaveCount(0);
    expect(backend.completed.has(scenario.taskId)).toBe(false);
    if (scenario.taskId === 17) {
      const save = page.waitForRequest('**/rest/v1/rpc/save_task_progress');
      await page.getByRole('button', { name: 'Отправить', exact: true }).click();
      expect((await save).postDataJSON()).toMatchObject({ p_task_id: 17, p_complete: true, p_response: { attachment_id: photo.id, reference_id: expect.stringMatching(/^photo-\d+$/), submitted_for_review: true } });
      await expect(page.getByRole('heading', { name: 'Задание выполнено', exact: true })).toBeVisible();
      expect(backend.completed.has(17)).toBe(true);
      await page.getByRole('article').getByRole('button', { name: 'К календарю', exact: true }).click();
      await expect(page.locator('.calendar-window').nth(16)).toHaveAccessibleName(/Выполнено/);
    }
  });
}
