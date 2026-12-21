import { test, expect } from '@playwright/test';
import { mockBackend, taskIdAtPosition, userId } from './fixture';
import { mandatoryCalendarDays } from '../src/utils/calendar';
import { readFileSync } from 'node:fs';

const memories = JSON.parse(readFileSync('public/collections/memories.json', 'utf8')) as Array<{ title?: string; entries: Array<{ name: string; photos: string[]; photoLinks: string[]; text: string }> }>;
const movies = JSON.parse(readFileSync('public/collections/movies.json', 'utf8')) as Array<{ title: string; imageUrl: string; sourceUrl: string; comment: string }>;

for (const width of [320, 1440]) {
  test(`7/7 uses completed positions and survives reload at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const backend = await mockBackend(page);
    for (const day of mandatoryCalendarDays) if (day !== 7) backend.completed.add(taskIdAtPosition(day));
    backend.responses[7] = { submitted_for_review: true, level: 'team' };
    await page.goto('/calendar');
    const badge = page.getByRole('button', { name: '7 из 7 обязательных заданий выполнены' });
    const dialog = page.locator('.calendar-completion-dialog');
    await expect(page.locator('.calendar-review')).toHaveCount(1);
    await expect(badge).toHaveCount(0);
    backend.completed.add(7);
    backend.options.delay = 500;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(dialog).toBeVisible();
    await expect(badge).toBeVisible();
    await page.screenshot({path: test.info().outputPath('completion.png')});
    await dialog.getByRole('button', { name: 'К календарю' }).click();
    await expect(dialog).not.toBeVisible();
    const badgeRect = (await badge.boundingBox())!;
    for (const window of await page.locator('.calendar-window').all()) {
      const rect = (await window.boundingBox())!;
      expect(badgeRect.x + badgeRect.width <= rect.x || rect.x + rect.width <= badgeRect.x || badgeRect.y + badgeRect.height <= rect.y || rect.y + rect.height <= badgeRect.y).toBe(true);
    }
    await badge.click();
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await page.getByRole('button', { name: /^День 3\./ }).click();
    await expect(page).toHaveURL(/\/task\/3$/);
    await page.getByRole('button', { name: /Назад к календарю|К календарю/ }).first().click();
    await expect(badge).toBeVisible();
    await expect(dialog).not.toBeVisible();
    await page.reload();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'К календарю' }).click();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(badge).toHaveCount(0);
    await expect(badge).toBeVisible();
    await expect(dialog).not.toBeVisible();
  });
  test(`collections keep long text and navigation inside the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const backend = await mockBackend(page);
    const long = 'Длинное воспоминание '.repeat(60);
    await page.route('**/collections/memories.json', route => route.fulfill({ json: [{title: 'Событие', entries: [{name:'Автор', role:'Должность', text:long, photoLinks:['https://example.test/photo']}] }] }));
    await page.route('**/collections/movies.json', route => route.fulfill({ json: [{title:'Первый фильм', comment:long, sourceUrl:'https://example.test/poster'}, {title:'Второй фильм'}] }));
    await page.goto('/task/23');
    await expect(page.locator('.memory-story')).toContainText(long.trim());
    const expand = page.getByRole('button', {name:'Читать полностью ↓'});
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(page.locator('.memory-text')).toHaveClass(/is-expanded/);
    expect(await page.locator('.memory-text').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await page.getByRole('button', {name:'Свернуть ↑'}).click();
    await expect(page.getByRole('link', {name:'Открыть фотографию'})).toHaveAttribute('href','https://example.test/photo');
    await expect.poll(() => backend.completed.has(23)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto('/task/24');
    await expect(page.locator('.movie-details h3')).toHaveText('Первый фильм');
    await expect(page.locator('.movie-comment')).toContainText(long.trim());
    await expect(page.getByRole('link', {name:'Открыть постер'})).toHaveAttribute('href','https://example.test/poster');
    await expect(page.locator('.movie-year')).toHaveCount(0);
    await page.getByRole('button', {name:'Следующая карточка'}).click();
    await expect(page.locator('.movie-details h3')).toHaveText('Второй фильм');
    await expect.poll(() => backend.completed.has(24)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
  test(`collections keep actual images, links and film order at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:900});
    await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
    await mockBackend(page, {realCollections:true, dateAtPosition: day => '2026-12-' + String(day).padStart(2,'0')});
    await page.addInitScript(() => { Math.random = () => .999999; });
    await page.goto('/task/23');
    await expect(page.locator('.collection-navigation output')).toHaveText('1 из ' + memories.length);
    await expect(page.locator('.memory-group-title')).toHaveText(memories[0]!.title!);
    const entry = page.locator('.memory-story').first();
    await expect(entry.locator('h4')).toHaveText(memories[0]!.entries[0]!.name);
    const photo = entry.locator('img.memory-photo');
    await photo.scrollIntoViewIfNeeded();
    await expect.poll(() => photo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(entry.getByRole('link').first()).toHaveAttribute('href', memories[0]!.entries[0]!.photoLinks[0]!);
    await page.screenshot({path:test.info().outputPath('memories.png'),fullPage:true});
    await page.getByRole('button',{name:'Следующая карточка'}).click();
    const multi = page.locator('.memory-story').first();
    await expect(multi.locator('.memory-photo-count')).toHaveText('1 / 3');
    await multi.getByRole('button',{name:'Фото 2',exact:true}).click();
    await expect(multi.locator('.memory-photo-count')).toHaveText('2 / 3');
    await expect(multi.locator('.memory-photo')).toHaveAttribute('src', new RegExp(memories[1]!.entries[0]!.photos[1]!));
    await expect(multi.getByRole('link')).toHaveAttribute('href',memories[1]!.entries[0]!.photoLinks[1]!);
    await page.getByRole('button',{name:'К календарю',exact:true}).first().click();
    await page.evaluate(() => { Math.random = () => 0; });
    await page.getByRole('button',{name:/^День 23\./}).click();
    await expect(page.locator('.collection-navigation output')).toHaveText('1 из ' + memories.length);
    await expect(page.locator('.memory-story').first().locator('h4')).toHaveText(memories[1]!.entries[0]!.name);

    await page.goto('/task/24');
    await expect(page.locator('.collection-navigation output')).toHaveText('1 из ' + movies.length);
    await expect(page.locator('.movie-details h3')).toHaveText(movies[0]!.title);
    const poster = page.locator('.movie-image');
    await poster.scrollIntoViewIfNeeded();
    await expect.poll(() => poster.evaluate((img:HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    await expect(page.getByRole('link',{name:'Открыть постер'})).toHaveAttribute('href', movies[0]!.sourceUrl);
    await page.screenshot({path:test.info().outputPath('movies.png'),fullPage:true});
    await page.getByRole('button',{name:'Следующая карточка'}).click();
    await expect(page.locator('.movie-details h3')).toHaveText(movies[1]!.title);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('7/7 is recomputed after logout, OTP login and account change', async ({page}) => {
  const backend = await mockBackend(page);
  for (const day of mandatoryCalendarDays) backend.completed.add(taskIdAtPosition(day));
  await page.goto('/calendar');
  const dialog = page.locator('.calendar-completion-dialog');
  const badge = page.getByRole('button',{name:'7 из 7 обязательных заданий выполнены'});
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button',{name:'К календарю'}).click();
  async function logout() {
    await page.locator('.calendar-menu summary').click();
    await page.getByRole('button',{name:'Выйти из аккаунта'}).click();
    await expect(page).toHaveURL(/\/auth$/);
    await expect(badge).toHaveCount(0);
  }
  async function login() {
    await page.route('**/auth/v1/verify', route => route.fulfill({json:{
      access_token:'local-audit-token', refresh_token:'local-refresh-token', expires_in:3600, token_type:'bearer', user:backend.user,
    }}));
    await page.route('**/auth/v1/otp', route => route.fulfill({json:{}}));
    await page.getByLabel('Корпоративная почта').fill(backend.user.email);
    await page.getByRole('button',{name:'Войти',exact:true}).click();
    await page.locator('#verification-digit-0').fill('123456');
    await page.getByRole('button',{name:'Подтвердить',exact:true}).click();
    await expect(page).toHaveURL(/\/calendar$/);
    await expect(page.locator('.calendar-window').first()).toBeEnabled();
  }
  await logout();
  await login();
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button',{name:'К календарю'}).click();
  await logout();
  backend.user.id = '00000000-0000-4000-8000-000000000002';
  backend.user.email = 'second@geropharm.com';
  backend.completed.clear();
  backend.options.delay = 300;
  await login();
  expect(backend.user.id).not.toBe(userId);
  await expect(badge).toHaveCount(0);
  await expect(dialog).toHaveCount(0);
});

test('collections keep all film titles, posters and original links in supplied order', async ({page}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({width:393,height:852});
  await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
  await mockBackend(page, {realCollections:true, dateAtPosition: day => '2026-12-' + String(day).padStart(2,'0')});
  await page.goto('/task/24');
  for (const [index, movie] of movies.entries()) {
    await expect(page.locator('.movie-details h3')).toHaveText(movie.title);
    await expect(page.getByRole('link',{name:'Открыть постер'})).toHaveAttribute('href',movie.sourceUrl);
    const poster = page.locator('.movie-image');
    await poster.scrollIntoViewIfNeeded();
    await expect.poll(() => poster.evaluate((img:HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    if (index < movies.length-1) await page.getByRole('button',{name:'Следующая карточка'}).click();
  }
  await expect(page.getByRole('button',{name:'Следующая карточка'})).toBeDisabled();
});

test('collections keep the original unlocking dates', async ({page}) => {
  await page.clock.setFixedTime(new Date('2026-12-22T12:00:00Z'));
  const backend = await mockBackend(page, {realCollections:true, dateAtPosition: day => '2026-12-' + String(day).padStart(2,'0')});
  for (const day of [23,24]) {
    await page.goto('/task/' + day);
    await expect(page.locator('.december-collection')).toHaveCount(0);
    expect(backend.completed.has(day)).toBe(false);
  }
  expect(backend.calls.some(path => path.endsWith('/save_task_progress'))).toBe(false);
});

test('7/7 appears on calendar return after the last mandatory answer is actually saved', async ({page}) => {
  const backend = await mockBackend(page);
  for (const day of mandatoryCalendarDays) if (day !== 14) backend.completed.add(taskIdAtPosition(day));
  await page.goto('/calendar');
  await expect(page.locator('.calendar-window').first()).toBeEnabled();
  await expect(page.locator('.calendar-mandatory-complete')).toHaveCount(0);
  await page.getByRole('button',{name:/^День 14\./}).click();
  for (const guess of ['ГЕРО', 'процесс', 'технолог', 'лидер', 'актив']) {
    await page.getByLabel('Ваш ответ', { exact: true }).fill(guess);
    await page.getByRole('button', { name: 'Вставить слово', exact: true }).click();
  }
  await expect.poll(() => backend.completed.has(taskIdAtPosition(14))).toBe(true);
  await page.getByRole('dialog').getByRole('button',{name:'К календарю',exact:true}).click();
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.locator('.calendar-completion-dialog')).toBeVisible();
  expect(backend.calls.filter(path => path.endsWith('/prepare_advent_calendar'))).toHaveLength(1);
});
