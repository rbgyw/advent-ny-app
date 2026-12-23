import { test, expect } from '@playwright/test';
import { mockBackend, taskIdAtPosition, userId } from './fixture';
import { mandatoryCalendarDays } from '../src/utils/calendar';
import { readFileSync } from 'node:fs';

const memories = JSON.parse(readFileSync('public/collections/memories.json', 'utf8')) as Array<{ title?: string; entries: Array<{ name: string; photos: string[]; text: string }> }>;
const movies = JSON.parse(readFileSync('public/collections/movies.json', 'utf8')) as Array<{ title: string; imageUrl: string; comment: string }>;

for (const width of [320, 393]) {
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
    const daily = (await page.locator('.calendar-daily').boundingBox())!;
    const badgeRect = (await badge.boundingBox())!;
    expect(badgeRect.y).toBeGreaterThanOrEqual(daily.y + daily.height);
    expect(badgeRect.x).toBeGreaterThan(width / 2);
    await page.screenshot({path: test.info().outputPath('mobile-badge.png'),fullPage:true});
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
}

async function expectNoWindowOverlap(page: import('@playwright/test').Page, selector: string) {
  const panel = (await page.locator(selector).boundingBox())!;
  expect(panel.x).toBeGreaterThanOrEqual(0);
  expect(panel.x + panel.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  for (const window of await page.locator('.calendar-window').all()) {
    const rect = (await window.boundingBox())!;
    expect(panel.x + panel.width <= rect.x || rect.x + rect.width <= panel.x || panel.y + panel.height <= rect.y || rect.y + rect.height <= panel.y).toBe(true);
  }
}

for (const width of [1024, 1440]) {
  test(`7/7 stays open without blocking the desktop calendar at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:811});
    const backend = await mockBackend(page);
    for (const day of mandatoryCalendarDays) if (day !== 7) backend.completed.add(taskIdAtPosition(day));
    backend.responses[7] = {submitted_for_review:true,level:'team'};
    await page.goto('/calendar');
    const panel = page.locator('.calendar-completion-panel');
    await expect(page.locator('.calendar-review')).toHaveCount(1);
    await expect(panel).toHaveCount(0);
    backend.completed.add(7);
    backend.options.delay = 500;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading')).toHaveText('Все обязательные задания выполнены!');
    const calendarAction = panel.getByRole('button',{name:'К календарю'});
    await expect(calendarAction).toBeVisible();
    await expect(panel.getByRole('button',{name:'Закрыть'})).toHaveCount(0);
    await calendarAction.click();
    await expect(page.locator('.calendar-window:focus')).toHaveCount(1);
    await expect(panel).toBeVisible();
    await expect(page.locator('.calendar-completion-dialog, .calendar-mandatory-complete')).toHaveCount(0);
    await expectNoWindowOverlap(page,'.calendar-completion-panel');
    await page.screenshot({path:test.info().outputPath('desktop-panel.png'),fullPage:true});
    await page.keyboard.press('Escape');
    await expect(panel).toBeVisible();
    await page.getByRole('button',{name:/^День 3\./}).click();
    await expect(page).toHaveURL(/\/task\/3$/);
    await page.getByRole('button',{name:/Назад к календарю|К календарю/}).first().click();
    await expect(panel).toBeVisible();
    await page.reload();
    await expect(panel).toBeVisible();
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(panel).toHaveCount(0);
    await expect(panel).toBeVisible();
    await page.setViewportSize({width:393,height:852});
    await expect(page.locator('.calendar-mandatory-complete')).toBeVisible();
    await expect(page.locator('.calendar-completion-dialog')).not.toBeVisible();
    await page.setViewportSize({width,height:811});
    await expect(panel).toBeVisible();
  });
}

// DevTools can emulate a touch pointer at ordinary desktop viewport sizes.
test.describe('wide touch and emulated desktop', () => {
  test.use({hasTouch:true,isMobile:true});
  for (const size of [{width:1366,height:768},{width:1440,height:811},{width:1920,height:1080}]) {
    test(`7/7 stays open on a desktop-shaped touch viewport at ${size.width}px`, async ({page}) => {
      await page.setViewportSize(size);
      const backend = await mockBackend(page);
      for (const day of mandatoryCalendarDays) backend.completed.add(taskIdAtPosition(day));
      await page.goto('/calendar');
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      const panel = page.locator('.calendar-completion-panel');
      const badge = page.locator('.calendar-mandatory-complete');
      await expect(panel).toBeVisible();
      await expect(badge).toHaveCount(0);
      await expect(page.locator('.calendar-completion-dialog')).toHaveCount(0);
      await expectNoWindowOverlap(page,'.calendar-completion-panel');
      await page.screenshot({path:test.info().outputPath('emulated-desktop-panel.png'),fullPage:true});
      await panel.getByRole('button',{name:'К календарю'}).click();
      await expect(page.locator('.calendar-window:focus')).toHaveCount(1);
      await expect(panel).toBeVisible();
      await page.setViewportSize({width:1376,height:1032});
      await expect(badge).toBeVisible();
      await expect(panel).toHaveCount(0);
      await page.setViewportSize(size);
      await expect(panel).toBeVisible();
      await expect(badge).toHaveCount(0);
    });
  }
});

test.describe('touch tablets', () => {
  test.use({hasTouch:true,isMobile:true});
  for (const size of [{width:768,height:1024},{width:1376,height:1032}]) {
    test(`7/7 badge sits next to the tablet roof at ${size.width}px`, async ({page}) => {
      await page.setViewportSize(size);
      const backend = await mockBackend(page);
      for (const day of mandatoryCalendarDays) backend.completed.add(taskIdAtPosition(day));
      await page.goto('/calendar');
      const dialog = page.locator('.calendar-completion-dialog');
      const badge = page.locator('.calendar-mandatory-complete');
      await expect(dialog).toBeVisible();
      await dialog.getByRole('button',{name:'К календарю'}).click();
      await expect(badge).toBeVisible();
      await expect(page.locator('.calendar-completion-panel')).toHaveCount(0);
      const firstWindow = (await page.locator('.calendar-window').first().boundingBox())!;
      const box = (await badge.boundingBox())!;
      expect(box.x).toBeGreaterThan(size.width/2);
      expect(box.y + box.height).toBeLessThan(firstWindow.y + firstWindow.height);
      await expectNoWindowOverlap(page,'.calendar-mandatory-complete');
      await page.screenshot({path:test.info().outputPath('tablet-badge.png'),fullPage:true});
      await badge.click();
      await expect(dialog).toBeVisible();
    });
  }
});

for (const width of [320,1440]) {
  test(`collections keep long text and navigation inside the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const backend = await mockBackend(page);
    const long = 'Длинное воспоминание '.repeat(60);
    await page.route('**/collections/memories.json', route => route.fulfill({ json: [{title: 'Событие', entries: [{name:'Автор', role:'Должность', text:long, photoLinks:['https://example.test/photo']}] }] }));
    await page.route('**/collections/movies.json', route => route.fulfill({ json: [
      { title: 'Первый фильм', author: 'Анна, Инженер, Москва\nИван, Аналитик', comment: long, sourceUrl: 'https://example.test/poster' },
      { title: 'Второй фильм', author: 'Праздничная классика' },
    ] }));
    await page.goto('/task/23');
    await expect(page.locator('.memory-story')).toContainText(long.trim());
    const expand = page.getByRole('button', {name:'Читать полностью ↓'});
    await expect(expand).toBeVisible();
    await expand.click();
    await expect(page.locator('.memory-text')).toHaveClass(/is-expanded/);
    expect(await page.locator('.memory-text').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
    await page.getByRole('button', {name:'Свернуть ↑'}).click();
    await expect(page.locator('.memory-story a, .memory-story img')).toHaveCount(0);
    await expect.poll(() => backend.completed.has(23)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.goto('/task/24');
    await expect(page.locator('.movie-details h3')).toHaveText('Первый фильм');
    await expect(page.locator('.movie-author strong')).toHaveText(['Анна', 'Иван']);
    await expect(page.locator('.movie-author span')).toHaveText(['Инженер, Москва', 'Аналитик']);
    await expect(page.locator('.movie-comment')).toContainText(long.trim());
    await expect(page.locator('.movie-details a, .movie-details img')).toHaveCount(0);
    await expect(page.locator('.movie-year')).toHaveCount(0);
    await page.getByRole('button', {name:'Следующая карточка'}).click();
    await expect(page.locator('.movie-details h3')).toHaveText('Второй фильм');
    await expect(page.locator('.movie-author strong')).toHaveText('Праздничная классика');
    await expect(page.locator('.movie-author span')).toHaveCount(0);
    await expect.poll(() => backend.completed.has(24)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
  test(`collections keep actual images without external links and film order at ${width}px`, async ({page}) => {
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
    await expect(entry.locator('a')).toHaveCount(0);
    await page.screenshot({path:test.info().outputPath('memories.png'),fullPage:true});
    await page.getByRole('button',{name:'Следующая карточка'}).click();
    const multi = page.locator('.memory-story').first();
    await expect(multi.locator('.memory-photo-count')).toHaveText('1 / 3');
    await multi.getByRole('button',{name:'Фото 2',exact:true}).click();
    await expect(multi.locator('.memory-photo-count')).toHaveText('2 / 3');
    await expect(multi.locator('.memory-photo')).toHaveAttribute('src', new RegExp(memories[1]!.entries[0]!.photos[1]!));
    await expect(multi.locator('a')).toHaveCount(0);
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
    await expect(page.locator('.movie-details a')).toHaveCount(0);
    await page.screenshot({path:test.info().outputPath('movies.png'),fullPage:true});
    await page.getByRole('button',{name:'Следующая карточка'}).click();
    await expect(page.locator('.movie-details h3')).toHaveText(movies[1]!.title);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

for (const width of [393, 1440]) {
  test(`7/7 is recomputed after logout, OTP login and account change at ${width}px`, async ({page}) => {
    await page.setViewportSize({width,height:852});
    const backend = await mockBackend(page);
    for (const day of mandatoryCalendarDays) backend.completed.add(taskIdAtPosition(day));
    await page.goto('/calendar');
    const dialog = page.locator('.calendar-completion-dialog');
    const badge = page.getByRole('button',{name:'7 из 7 обязательных заданий выполнены'});
    const panel = page.locator('.calendar-completion-panel');
    async function expectCompletion() {
      if (width === 1440) {
        await expect(panel).toBeVisible();
        await expect(dialog).toHaveCount(0);
      } else {
        await expect(dialog).toBeVisible();
        await dialog.getByRole('button',{name:'К календарю'}).click();
      }
    }
    await expectCompletion();
    async function logout() {
      await page.locator('.calendar-menu summary').click();
      await page.getByRole('button',{name:'Выйти из аккаунта'}).click();
      await expect(page).toHaveURL(/\/auth$/);
      await expect(badge).toHaveCount(0);
      await expect(panel).toHaveCount(0);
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
    await expectCompletion();
    await logout();
    backend.user.id = '00000000-0000-4000-8000-000000000002';
    backend.user.email = 'second@geropharm.com';
    backend.completed.clear();
    backend.options.delay = 300;
    await login();
    expect(backend.user.id).not.toBe(userId);
    await expect(badge).toHaveCount(0);
    await expect(dialog).toHaveCount(0);
    await expect(panel).toHaveCount(0);
  });
}

test('collections keep all film titles and local posters without links in supplied order', async ({page}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({width:393,height:852});
  await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
  await mockBackend(page, {realCollections:true, dateAtPosition: day => '2026-12-' + String(day).padStart(2,'0')});
  await page.goto('/task/24');
  for (const [index, movie] of movies.entries()) {
    await expect(page.locator('.movie-details h3')).toHaveText(movie.title);
    await expect(page.locator('.movie-details a')).toHaveCount(0);
    const poster = page.locator('.movie-image:first-child');
    await poster.scrollIntoViewIfNeeded();
    await expect.poll(() => poster.evaluate((img:HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
    expect(await poster.evaluate((img: HTMLImageElement) => new URL(img.currentSrc).pathname)).toBe('/collections/' + movie.imageUrl);
    const { width, height } = (await poster.boundingBox())!;
    expect(width / height).toBeCloseTo(0.75, 2);
    if (index < movies.length-1) await page.getByRole('button',{name:'Следующая карточка'}).click();
  }
  await expect(page.getByRole('button',{name:'Следующая карточка'})).toBeDisabled();
});

test('collections keep the mobile poster size in the full-width desktop film card', async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 900 });
  await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
  await mockBackend(page, { realCollections: true, dateAtPosition: day => '2026-12-' + String(day).padStart(2, '0') });
  await page.goto('/task/24');

  const collection = page.locator('.movie-collection');
  const poster = collection.locator('.movie-image');
  await expect(poster).toBeVisible();
  const mobilePoster = (await poster.boundingBox())!;

  await page.setViewportSize({ width: 1440, height: 900 });
  const content = (await page.locator('.december-content').boundingBox())!;
  for (const selector of ['h2', '.collection-navigation', '.collection-card']) {
    const box = (await collection.locator(selector).boundingBox())!;
    expect(box.x).toBeCloseTo(content.x);
    expect(box.width).toBeCloseTo(content.width);
  }
  for (const selector of ['h3', '.movie-authors', '.movie-comment']) {
    const text = (await collection.locator(selector).boundingBox())!;
    expect(text.width).toBeGreaterThan(content.width * 0.85);
  }

  const desktopPoster = (await poster.boundingBox())!;
  expect(Math.abs(desktopPoster.width - mobilePoster.width)).toBeLessThan(1);
  expect(desktopPoster.x + desktopPoster.width / 2).toBeCloseTo(content.x + content.width / 2);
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
