import { test, expect } from '@playwright/test';
import { mockBackend } from './fixture';
test('draft and completion preserve progress and reuse the calendar on return', async ({ page }) => {
  const backend = await mockBackend(page, { genericTasks: true });
  const summaryReads: string[] = [];
  const detailReads: string[] = [];
  const responseReads: string[] = [];
  // The return happens inside the calendar's 30-second freshness window.
  await page.clock.setFixedTime(new Date('2026-12-23T12:00:00+03:00'));
  page.on('request', request => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/rest/v1/task_responses')) responseReads.push(url.searchParams.get('task_id') ?? '');
    if (!url.pathname.endsWith('/rest/v1/user_tasks')) return;
    const select = url.searchParams.get('select') ?? '';
    if (select.includes('summary:tasks')) summaryReads.push(select);
    if (select.includes('task:tasks')) detailReads.push(url.searchParams.get('task_id') ?? '');
  });
  await page.goto('/calendar'); await expect(page.locator('.calendar-window').nth(8)).toBeEnabled();
  const canvas = await page.locator('.calendar-canvas').elementHandle();
  await expect(page.locator('.calendar-window').nth(8)).toBeVisible();
  const transform = await canvas!.evaluate(element => element.parentElement!.style.transform);
  await page.locator('.calendar-window').nth(8).click();
  await page.locator('textarea').fill('Мой ответ');
  expect(await canvas!.evaluate(element => element.parentElement!.style.transform)).toBe(transform);
  await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect.poll(() => backend.responses[9]?.text).toBe('Мой ответ');
  await expect(page.getByRole('button', { name: 'Завершить задание', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: 'Завершить задание', exact: true }).click();
  await expect(page.getByText('Задание выполнено!', { exact: true })).toBeVisible();
  await page.evaluate(() => {
    const monitor = document.createElement('meta');
    monitor.id = 'return-loading-check';
    document.head.append(monitor);
    new MutationObserver(records => {
      if (records.some(record => Array.from(record.addedNodes).some(node => node instanceof Element && node.matches('.screen-loader')))) {
        monitor.dataset.loaderMounted = 'true';
      }
    }).observe(document.querySelector('#app')!, { childList: true, subtree: true });
  });
  await page.getByRole('button', { name: '← Назад к календарю', exact: true }).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.locator('.calendar-canvas')).toBeVisible();
  expect(await canvas!.evaluate(element => element === document.querySelector('.calendar-canvas'))).toBe(true);
  expect(await page.locator('#return-loading-check').getAttribute('data-loader-mounted')).toBeNull();
  expect(backend.calls.filter(path => path.endsWith('/prepare_advent_calendar'))).toHaveLength(1);
  // Calendar summaries now use a lightweight user_tasks embed. Opening day 9
  // fetches only its content; returning and reopening must reuse both caches.
  expect(summaryReads).toHaveLength(1);
  expect(detailReads.filter(filter => filter === 'in.(9)')).toHaveLength(1);
  expect(detailReads.every(filter => /^in\.\(\d+(?:,\d+)*\)$/.test(filter))).toBe(true);
  expect(detailReads.filter(filter => filter !== 'in.(9)').every(filter => !filter.slice(4, -1).split(',').includes('9'))).toBe(true);
  expect(backend.calls).not.toContain('/rest/v1/tasks');
  // Two reads after the two saves are intentional, but never a bulk response read.
  expect(responseReads).toEqual(['eq.9', 'eq.9']);
  await page.locator('.calendar-window').nth(8).click();
  await expect(page.locator('textarea')).toHaveValue('Мой ответ');
  expect(summaryReads).toHaveLength(1);
  expect(detailReads.filter(filter => filter === 'in.(9)')).toHaveLength(1);
  expect(responseReads).toEqual(['eq.9', 'eq.9']);
  expect(backend.calls.filter(path => path.endsWith('/prepare_advent_calendar'))).toHaveLength(1);
});
test('fortune opens animates saves and reopens the same prediction without another write', async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto('/task/25');
  await page.getByRole('button', { name: 'Открыть печеньку' }).click();
  await expect(page.locator('.fortune-text')).toBeVisible();
  const prediction = await page.locator('.fortune-text').innerText();
  await expect.poll(() => backend.completed.has(25)).toBe(true);
  await page.locator('.fortune-header button').click();
  await page.locator('.calendar-window').nth(24).click();
  await expect(page.locator('.fortune-text')).toHaveText(prediction);
  expect(backend.calls.filter(path => path.endsWith('/save_task_progress'))).toHaveLength(1);
});
test('failed fortune save keeps the result hidden until a successful retry', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const backend = await mockBackend(page, { failSave: true });
  await page.goto('/task/25'); await page.getByRole('button', { name: 'Открыть печеньку' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.fortune-text')).toHaveCount(0);
  backend.options.failSave = false;
  await page.getByRole('button', { name: 'Попробовать снова', exact: true }).click();
  await expect.poll(() => backend.completed.has(25)).toBe(true);
  await expect(page.locator('.fortune-text')).toBeVisible();
  expect(typeof backend.responses[25]?.fortune_index).toBe('number');
});
test('an old task save error does not appear on another task', async ({ page }) => {
  await mockBackend(page, { genericTasks: true, failSave: true, delay: 100 });
  await page.goto('/task/9'); await page.locator('textarea').fill('Ответ');
  await page.getByRole('button', { name: 'Сохранить черновик', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Завершить задание', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '← Назад к календарю', exact: true }).click();
  await page.locator('.calendar-window').nth(24).click();
  await page.getByRole('button', { name: 'Открыть печеньку' }).waitFor();
  await expect(page.getByRole('alert')).toHaveCount(0);
});
