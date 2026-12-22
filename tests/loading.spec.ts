import { test, expect, type Page } from '@playwright/test';
import { mockBackend, userId } from './fixture';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

function resourceDiagnostics(page: Page) {
  const messages: string[] = [];
  page.on('console', message => {
    if (message.text().startsWith('[advent]')) messages.push(message.text());
  });
  return messages;
}

test('calendar waits for data but reveals controls before a slow decorative layer', async ({ page }) => {
  await mockBackend(page, { completed: true, lockedAfter: 1 });
  const data = barrier(), shade = barrier(), requested = barrier();
  await page.route('**/rest/v1/user_tasks?*', async route => { await data.wait; await route.fallback(); });
  await page.route('**/91-2080-*.svg', async route => { requested.release(); await shade.wait; await route.continue(); });
  await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.screen-loader [role=status]')).toHaveText('Открываем календарь...');
  await expect(page.locator('.screen-content')).toHaveAttribute('inert', '');
  await expect(page.locator('.calendar-page')).toBeHidden();
  data.release();
  await requested.wait;
  await expect(page.locator('.calendar-completed').first()).toBeVisible();
  await expect(page.locator('.calendar-window').first()).toBeEnabled();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  shade.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.calendar-completed').first()).toBeVisible();
  await expect(page.locator('.calendar-illustration')).toBeVisible();
  await expect(page.locator('.calendar-window').nth(1)).toBeDisabled();
  await expect.poll(() => page.locator('.calendar-page img').evaluateAll(images => images.every(image => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0))).toBe(true);
});

test('late calendar responses clear the timeout without a page reload', async ({ page }) => {
  await page.clock.install();
  await mockBackend(page, { completed: true });
  const responses = barrier(), requested = barrier();
  await page.route('**/rest/v1/user_tasks?*', async route => {
    if (!new URL(route.request().url()).searchParams.get('select')?.includes('summary:tasks')) return route.fallback();
    requested.release();
    await responses.wait;
    await route.fallback();
  });
  await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
  await requested.wait;
  await page.clock.fastForward(30_001);
  await expect(page.locator('.screen-loader')).toContainText('Загрузка занимает слишком много времени');
  responses.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.calendar-window').first()).toBeEnabled();
  await expect(page.locator('.calendar-completed').first()).toBeVisible();
});

for (const width of [393, 1440]) {
  test(`retry restarts a stalled calendar without navigation at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.clock.install();
    await mockBackend(page, { completed: true });
    const releaseFirst = barrier(), requested = barrier();
    let attempts = 0;
    let documents = 0;
    page.on('request', request => {
      if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents++;
    });
    await page.route('**/rest/v1/user_tasks?*', async route => {
      if (!new URL(route.request().url()).searchParams.get('select')?.includes('summary:tasks')) return route.fallback();
      if (++attempts === 1) {
        requested.release();
        await releaseFirst.wait;
        await route.abort().catch(() => {});
        return;
      }
      await route.fallback();
    });
    await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
    try {
      await requested.wait;
      await page.clock.fastForward(30_001);
      await expect(page.locator('.screen-loader')).toContainText('Загрузка занимает слишком много времени');
      await page.getByRole('button', { name: 'Попробовать снова' }).click();
      await expect(page.locator('.calendar-completed').first()).toBeVisible();
      await expect(page).toHaveURL('/calendar');
      expect(attempts).toBe(2);
      expect(documents).toBe(1);
    } finally { releaseFirst.release(); }
  });
}

const desktopHouse = /\/assets\/house-[\w-]{8}\.svg$/;
for (const { width, asset } of [
  { width: 393, asset: '**/0b1c1bca-21d4-457e-923b-451b4ee96792-*.svg' },
  { width: 1440, asset: desktopHouse },
]) {
  test(`calendar opens with usable fallback windows while the house loads at ${width}px`, async ({ page }) => {
    await mockBackend(page, { completed: true });
    await page.setViewportSize({ width, height: 900 });
    const house = barrier(), requested = barrier();
    await page.route(asset, async route => { requested.release(); await house.wait; await route.continue(); });
    await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
    await requested.wait;
    const canvas = page.locator('.calendar-canvas');
    const number = canvas.locator('[data-name="window-1"] > p');
    await expect(page.locator('.screen-loader')).toHaveCount(0);
    await expect(page.locator('.calendar-daily')).toBeVisible();
    await expect(canvas).toHaveAttribute('data-house', 'fallback');
    await expect(number).toBeHidden();
    await expect(canvas.locator('.calendar-window').first()).toBeEnabled();
    await expect(canvas.locator('.calendar-window').first()).toHaveText('1');
    await expect(canvas.locator('.calendar-completed').first()).toBeVisible();
    house.release();
    await expect(canvas).toHaveAttribute('data-house', 'ready');
    await expect(number).toBeVisible();
    await expect(canvas.locator('.calendar-window').first()).toBeVisible();
    await expect(canvas.locator('.calendar-completed').first()).toBeVisible();
  });
}

test('windows remain usable when the calendar house is unavailable', async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route(desktopHouse, route => route.fulfill({ status: 404 }));
  await page.goto('/calendar');
  const canvas = page.locator('.calendar-canvas');
  await expect(canvas).toHaveAttribute('data-house', 'fallback');
  await expect(canvas.locator('.calendar-illustration')).toBeHidden();
  const firstWindow = canvas.locator('.calendar-window').first();
  await expect(firstWindow).toHaveText('1');
  await firstWindow.click();
  await expect(page).toHaveURL('/task/1');
});

test('a direct task visit opens the calendar on return while the title loads', async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = barrier(), requested = barrier();
  const calendarTitle = /\/assets\/title-[\w-]{8}\.svg$/;
  const calendarRequests: string[] = [];
  page.on('request', request => {
    if (/\/assets\/CalendarView-|\/assets\/house-/.test(request.url())) calendarRequests.push(request.url());
  });
  await page.route(calendarTitle, async route => { requested.release(); await title.wait; await route.continue(); });
  await page.goto('/task/25');
  const back = page.locator('.fortune-header .calendar-return');
  await expect(back).toBeVisible();
  expect(calendarRequests).toEqual([]);
  await back.click();
  await requested.wait;
  await expect(page).toHaveURL('/calendar');
  await expect(page.locator('.calendar-canvas')).toHaveAttribute('data-house', 'ready');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.calendar-page')).toBeVisible();
  title.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.desktop-calendar-title')).toBeVisible();
  await expect(page.locator('.desktop-house')).toBeVisible();
});

test('a cached calendar stays usable while stale assignments refresh in the background', async ({ page }) => {
  const backend = await mockBackend(page);
  await page.goto('/calendar');
  await page.locator('.calendar-window').first().click();
  await expect(page.locator('.task-content-return')).toBeVisible();
  await page.clock.setFixedTime(new Date(Date.now() + 31_000));
  backend.completed.add(7);

  const refresh = barrier(), requested = barrier();
  await page.route('**/rest/v1/user_tasks?*', async route => {
    requested.release();
    await refresh.wait;
    await route.fallback();
  });
  await page.locator('.task-content-return').click();
  await requested.wait;
  const window = page.locator('.calendar-window').nth(6);
  await expect(window).toBeVisible();
  await expect(window).toBeEnabled();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(window.locator('.calendar-completed')).toHaveCount(0);
  refresh.release();
  await expect(window.locator('.calendar-completed')).toBeVisible();
});

test('a stalled calendar house falls back to numbered buttons and can still recover', async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const house = barrier();
  await page.route(desktopHouse, async route => { await house.wait; await route.continue(); });
  await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
  const canvas = page.locator('.calendar-canvas');
  await expect(canvas).toHaveAttribute('data-house', 'fallback', { timeout: 9_000 });
  await expect(canvas.locator('.calendar-window').first()).toBeEnabled();
  house.release();
  await expect(canvas).toHaveAttribute('data-house', 'ready');
  await expect(canvas.locator('[data-name="window-1"] > p')).toBeVisible();
});

test('the logo opens the splash only after its title artwork is ready', async ({ page }) => {
  await mockBackend(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const title = barrier(), requested = barrier();
  await page.route('**/heading-first-*.svg', async route => { requested.release(); await title.wait; await route.continue(); });
  await page.goto('/calendar');
  await page.locator('.calendar-brand-link').click();
  await requested.wait;
  await expect(page).toHaveURL('/');
  await expect(page.locator('.screen-loader')).toBeVisible();
  await expect(page.locator('.screen-loader [role=status]')).toHaveText('Загружаем заставку…');
  await expect(page.locator('.splash-title-wide')).toBeHidden();
  await expect(page.locator('.splash-start')).toBeHidden();
  title.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.splash-title-wide')).toBeVisible();
  await expect(page.locator('.splash-title-wide img')).toHaveCount(4);
  await expect(page.getByRole('link', { name: 'Начать' })).toBeVisible();
});

test('the splash uses its text title when a title image is unavailable', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.route('**/heading-first-*.svg', route => route.fulfill({ status: 404 }));
  await page.goto('/');
  await expect(page.locator('.splash-title-wide')).toBeHidden();
  await expect(page.locator('.splash-title-fallback')).toHaveText('Новогодний адвент-календарь');
  await expect(page.locator('.splash-title-fallback')).toBeVisible();
  await page.getByRole('link', { name: 'Начать' }).click();
  await expect(page).toHaveURL('/rules');
});

test('task reveals text with a fallback font while its custom font is pending', async ({ page }) => {
  await mockBackend(page);
  const font = barrier(), requested = barrier();
  await page.route('**/STIXTwoText-*.woff2', async route => { requested.release(); await font.wait; await route.continue(); });
  await page.goto('/task/1', { waitUntil: 'domcontentloaded' });
  await requested.wait;
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.first-task-page')).toBeVisible();
  await expect(page.locator('.first-task-page h1')).toBeVisible();
  font.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.first-task-page')).toBeVisible();
});

test('loader fits narrow, landscape, tablet and desktop screens and respects reduced motion', async ({ page }) => {
  await mockBackend(page);
  const data = barrier();
  await page.route('**/rest/v1/user_tasks?*', async route => { await data.wait; await route.fallback(); });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.screen-loader')).toBeVisible();
  for (const viewport of [{ width: 320, height: 568 }, { width: 393, height: 852 }, { width: 844, height: 390 }, { width: 768, height: 1024 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    const layout = await page.locator('.screen-loader').evaluate(element => {
      const box = element.getBoundingClientRect();
      const snow = element.querySelector('.screen-loader-snowflake')!;
      const snowBox = snow.getBoundingClientRect();
      const text = element.querySelector('.screen-loader-label')!.getBoundingClientRect();
      return { width: box.width, height: box.height, snowWidth: snowBox.width, center: snowBox.x + snowBox.width / 2, textBottom: text.bottom, textTop: text.top, snowBottom: snowBox.bottom, animation: getComputedStyle(snow).animationName };
    });
    expect(layout.width).toBe(viewport.width);
    expect(layout.height).toBe(viewport.height);
    expect(layout.snowWidth).toBe(75);
    expect(layout.center).toBe(viewport.width / 2);
    expect(layout.textTop).toBeGreaterThan(layout.snowBottom);
    expect(layout.textBottom).toBeLessThan(viewport.height);
    expect(layout.animation).toBe('none');
    if (viewport.width === 393 || viewport.width === 1440) await page.screenshot({ path: test.info().outputPath(`advent-loader-${viewport.width}.png`) });
  }
  data.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
});

test('OTP login opens the calendar after RPC 204 and an optional illustration 404', async ({ page }) => {
  await mockBackend(page, { authenticated: false });
  const email = 'audit@geropharm.com';
  const messages = resourceDiagnostics(page);
  await page.route('**/auth/v1/otp', route => route.fulfill({ json: {} }));
  await page.route('**/auth/v1/verify', async route => {
    expect(route.request().postDataJSON()).toMatchObject({ email, token: '123456', type: 'email' });
    await route.fulfill({ json: {
      access_token: 'local-audit-token', refresh_token: 'local-refresh-token', expires_in: 3600, token_type: 'bearer',
      user: { id: userId, email, email_confirmed_at: '2026-01-01T00:00:00Z', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' },
    } });
  });
  await page.route('**/rest/v1/rpc/prepare_advent_calendar', route => route.fulfill({ status: 204 }));
  await page.route('**/91-1115-*.svg', route => route.fulfill({ status: 404 }));
  const prepared = page.waitForResponse(response => response.url().endsWith('/rpc/prepare_advent_calendar') && response.status() === 204);
  await page.goto('/auth');
  await page.getByLabel('Корпоративная почта').fill(email);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Войти', exact: true }).click();
  await page.locator('#verification-digit-0').fill('123456');
  await page.getByRole('button', { name: 'Подтвердить', exact: true }).click();
  await prepared;
  await expect(page).toHaveURL('/calendar');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('img[data-screen-image-fallback]').first()).toHaveCSS('opacity', '0');
  expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/optional image load: .*\/assets\/91-1115-.*\.svg$/)]));
  expect(messages.join()).not.toMatch(/audit@|local-audit-token|123456/);
  await page.locator('.calendar-window').first().click();
  await expect(page).toHaveURL('/task/1');
});

test('an image decode failure keeps the calendar usable and supplies a text heading', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  await page.addInitScript(() => {
    const decode = HTMLImageElement.prototype.decode;
    HTMLImageElement.prototype.decode = function () {
      if (this.classList.contains('desktop-calendar-title')) return Promise.reject(new DOMException('Decode failed', 'EncodingError'));
      return decode.call(this);
    };
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/calendar');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.calendar-title-fallback')).toBeVisible();
  await expect(page.locator('.calendar-window').first()).toBeEnabled();
  await expect.poll(() => messages).toEqual(expect.arrayContaining([expect.stringMatching(/optional image decode: .*\/assets\/.*\.svg$/)]));
});

test('a missing background and font fall back to the background color and system font', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  await page.route('**/assets/FirstTaskScreen-*.css', async route => {
    const response = await route.fetch();
    const css = await response.text();
    // Vite inlines this task's background. Exercise the emitted-file case too.
    await route.fulfill({ response, body: `${css}\n.first-task-page { background-image: url('/assets/screen-bg-aBcDe123.svg?token=private') !important; }` });
  });
  await page.route('**/assets/screen-bg-aBcDe123.svg*', route => route.fulfill({ status: 404 }));
  await page.route('**/assets/STIXTwoText-*.woff2', route => route.fulfill({ status: 404 }));
  await page.goto('/task/1');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.first-task-page')).toHaveCSS('background-color', 'rgb(198, 61, 15)');
  await expect(page.locator('h1')).toBeVisible();
  await expect.poll(() => messages).toEqual(expect.arrayContaining([
    expect.stringMatching(/optional background load: .*\/assets\/screen-bg-aBcDe123\.svg$/),
    expect.stringMatching(/optional font load: .*\/assets\/STIXTwoText-.*\.woff2$/),
  ]));
  expect(messages.join()).not.toContain('token=private');
});

test('a stalled optional image times out without blocking the calendar', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  const asset = barrier();
  await page.route('**/91-1115-*.svg', async route => { await asset.wait; await route.continue(); });
  try {
    await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.screen-loader')).toHaveCount(0);
    await expect(page.locator('.calendar-window').first()).toBeEnabled();
    await expect.poll(() => messages, { timeout: 7_000 }).toEqual(expect.arrayContaining([expect.stringMatching(/optional image timeout: .*\/assets\/91-1115-.*\.svg$/)]));
  } finally {
    asset.release();
  }
  await expect(page.locator('img[data-screen-image-fallback]')).toHaveCount(0);
});

test('an unavailable game image offers a local retry without hiding the whole task', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  const asset = '**/stereo_mobile-*.png';
  await page.route(asset, route => route.fulfill({ status: 404 }));
  await page.goto('/task/11');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.stereo-page')).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('Не удалось загрузить изображение задания');
  await expect.poll(() => messages).toEqual(expect.arrayContaining([expect.stringMatching(/optional image load: .*\/assets\/stereo_mobile-.*\.png$/)]));
  await page.unroute(asset);
  await page.getByRole('button', { name: 'Попробовать снова' }).click();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.stereo-photo')).toBeVisible();
});

test('leaving a pending task never reveals it over the next screen', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/calendar');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  const code = barrier(), requested = barrier();
  await page.route('**/FirstTaskScreen-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  await page.locator('.calendar-window').first().click();
  await requested.wait;
  await expect(page.locator('.screen-loader [role=status]')).toHaveText('Загружаем задание...');
  await page.goBack();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.calendar-page')).toBeVisible();
  code.release();
  await expect(page.locator('.first-task-page')).toHaveCount(0);
});

test('saving a task keeps its screen visible', async ({ page }) => {
  // Exercise saving while the film task is accepting recommendations.
  await page.clock.setFixedTime(new Date('2026-12-12T12:00:00+03:00'));
  await mockBackend(page, { delay: 80 });
  await page.goto('/task/12');
  await page.getByLabel('Название фильма').fill('Зимняя история');
  await page.getByRole('button', { name: 'Посоветовать фильм', exact: true }).click();
  await expect(page.locator('.film-page')).toBeVisible();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('warm gradient remains responsive while an optional font is pending', async ({ page }) => {
  await mockBackend(page);
  const font = barrier(), requested = barrier();
  await page.route('**/STIXTwoText-*.woff2', async route => { requested.release(); await font.wait; await route.continue(); });
  await page.goto('/task/4', { waitUntil: 'domcontentloaded' });
  await requested.wait;
  await expect(page.locator('.memory-page')).toBeVisible();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  const gradient = page.locator('.memory-gradient');
  const before = await gradient.evaluate(element => getComputedStyle(element).transform);
  await page.setViewportSize({ width: 844, height: 390 });
  await expect.poll(() => gradient.evaluate(element => getComputedStyle(element).transform)).not.toBe(before);
  await expect(gradient).toHaveCSS('background-image', /radial-gradient/);
  font.release();
});

test('a completed task waits for readiness before showing its full result screen', async ({ page }) => {
  const backend = await mockBackend(page, { completed: true });
  backend.responses[20] = { result: 'wished' };
  const data = barrier(), requested = barrier();
  await page.route('**/rest/v1/rpc/is_admin', async route => { requested.release(); await data.wait; await route.fallback(); });
  await page.goto('/task/20', { waitUntil: 'domcontentloaded' });
  await requested.wait;
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.screen-loader')).toBeVisible();
  data.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('.guiding-result')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('night boot loader fills non-iPhone aspect ratios without SVG side bars', async ({ page }) => {
  await mockBackend(page);
  const code = barrier(), requested = barrier();
  await page.route('**/assets/index-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  await page.goto('/task/6', { waitUntil: 'commit' });
  await requested.wait;
  for (const viewport of [{ width: 551, height: 917 }, { width: 844, height: 390 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    const loader = page.locator('#startup-loader');
    await expect(loader).toHaveCSS('background-image', /linear-gradient/);
    await expect(loader).not.toHaveCSS('background-image', /url\(/);
    const box = await loader.boundingBox();
    expect(box).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
    if (viewport.width === 551) await page.screenshot({ path: test.info().outputPath('advent-loader-no-side-bars.png') });
  }
  code.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
});

test('focused calendar controls are made inert without aria-hidden violations on navigation', async ({ page }) => {
  await mockBackend(page);
  const warnings: string[] = [];
  page.on('console', message => { if (/aria-hidden|retained focus|Blocked aria/i.test(message.text())) warnings.push(message.text()); });
  const accessibility = await page.context().newCDPSession(page);
  await accessibility.send('Accessibility.enable');
  await page.goto('/calendar');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  const code = barrier(), requested = barrier();
  await page.route('**/SixthTaskScreen-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  const window = page.locator('.calendar-window').nth(5);
  await window.focus();
  await expect(window).toBeFocused();
  await page.keyboard.press('Enter');
  await requested.wait;
  await expect(page.locator('.screen-content')).toHaveAttribute('inert', '');
  await expect(page.locator('.screen-content')).not.toHaveAttribute('aria-hidden');
  await accessibility.send('Accessibility.getFullAXTree');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[inert], [aria-hidden=true]'))).toBe(false);
  code.release();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('main')).toBeFocused();
  await page.getByRole('button', { name: /Назад к календарю|К календарю/ }).first().click();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await expect(page.locator('main')).toBeFocused();
  await accessibility.send('Accessibility.getFullAXTree');
  expect(warnings).toEqual([]);
});

test('a failed route moves keyboard focus to retry and keeps the previous screen inert', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  await page.goto('/calendar');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await page.route('**/TaskView-*.js', route => route.abort());
  await page.locator('.calendar-window').first().press('Enter');
  await expect(page.locator('.screen-loader [role=alert]')).toContainText('Не удалось открыть страницу');
  await expect(page.locator('.screen-content')).toHaveAttribute('inert', '');
  await expect(page.locator('.calendar-page')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Попробовать снова' })).toBeFocused();
  expect(await page.getByRole('button').count()).toBe(1);
  expect(messages).toEqual(expect.arrayContaining([expect.stringMatching(/critical module load: .*\/assets\/TaskView-.*\.js$/)]));
});


test('direct task 4 and nested-route refresh retain the authorized crossword', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/task/3');
  await expect(page.locator('.crossword-page')).toBeVisible();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  await page.reload();
  await expect(page).toHaveURL('/task/3');
  await expect(page.locator('.crossword-page')).toBeVisible();
  await expect(page.locator('.screen-loader')).toHaveCount(0);
});

test('an entry module 404 leaves a working startup retry before Vue exists', async ({ page }) => {
  await mockBackend(page);
  await page.route('**/assets/index-*.js', route => route.fulfill({ status: 404 }));
  await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#startup-status')).toHaveAttribute('role', 'alert');
  await expect(page.locator('#startup-retry')).toBeVisible();
  await page.unroute('**/assets/index-*.js');
  await page.locator('#startup-retry').click();
  await expect(page.locator('.calendar-page')).toBeVisible();
});

test('a failed child module is diagnosed separately and can reload after a build change', async ({ page }) => {
  await mockBackend(page);
  const messages = resourceDiagnostics(page);
  await page.route('**/FourthTaskScreen-*.js', route => route.fulfill({ status: 404 }));
  await page.goto('/task/3');
  await expect(page.getByRole('button', { name: 'Загрузить снова' })).toBeVisible();
  expect(messages.some(message => /critical module load: .*FourthTaskScreen/.test(message))).toBe(true);
  await page.unroute('**/FourthTaskScreen-*.js');
  await page.getByRole('button', { name: 'Загрузить снова' }).click();
  await expect(page.locator('.crossword-page')).toBeVisible();
});

test('a stalled entry module offers retry after a bounded startup wait', async ({ page }) => {
  await mockBackend(page);
  await page.clock.install();
  const code = barrier(), requested = barrier();
  await page.route('**/assets/index-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  await page.goto('/calendar', { waitUntil: 'commit' });
  await requested.wait;
  // The preload scanner can request JS before the inline startup timer runs.
  await expect(page.locator('#startup-loader')).toHaveAttribute('data-theme', 'calendar');
  await page.clock.fastForward(30_001);
  await expect(page.locator('#startup-status')).toHaveAttribute('role', 'alert');
  await expect(page.locator('#startup-retry')).toBeVisible();
  code.release();
  await expect(page.locator('.calendar-page')).toBeVisible();
});

test('a stalled route import offers retry instead of an endless navigation loader', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/calendar');
  await expect(page.locator('.calendar-page')).toBeVisible();
  await page.clock.install();
  const code = barrier(), requested = barrier();
  await page.route('**/TaskView-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  await page.locator('.calendar-window').first().click();
  await requested.wait;
  await page.clock.fastForward(30_001);
  await expect(page.locator('.screen-loader [role=alert]')).toContainText('Не удалось завершить переход');
  await expect(page.getByRole('button', { name: 'Попробовать снова' })).toBeVisible();
  code.release();
});

test('a stalled child component has a local module timeout and retry', async ({ page }) => {
  await mockBackend(page);
  await page.clock.install();
  const code = barrier(), requested = barrier();
  await page.route('**/FourthTaskScreen-*.js', async route => { requested.release(); await code.wait; await route.continue(); });
  await page.goto('/task/3', { waitUntil: 'domcontentloaded' });
  await requested.wait;
  await page.clock.fastForward(25_001);
  await expect(page.getByText('Не удалось загрузить код задания. Обновите страницу и попробуйте снова.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Загрузить снова' })).toBeVisible();
  code.release();
});

test('calendar stays usable while priority details are slow; other task content loads only on click', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-25T12:00:00+03:00'));
  const backend = await mockBackend(page);
  backend.completed.add(4);
  backend.responses[7] = { submitted_for_review: true };
  const priority = barrier(), requested = barrier();
  const detailReads: string[] = [];
  await page.route('**/rest/v1/user_tasks?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('select')?.includes('task:tasks')) {
      detailReads.push(params.get('task_id') ?? '');
      if (detailReads.length === 1) {
        requested.release();
        await priority.wait;
        await route.fallback().catch(() => {});
        return;
      }
    }
    await route.fallback();
  });
  try {
    await page.goto('/calendar', { waitUntil: 'domcontentloaded' });
    await requested.wait;
    await expect(page.locator('.screen-loader')).toHaveCount(0);
    await expect(page.locator('.calendar-window').nth(2).locator('.calendar-completed')).toBeVisible();
    await expect(page.locator('.calendar-window').nth(6).locator('.calendar-review')).toBeVisible();
    expect(detailReads).toEqual(['in.(4,7,11,14,17,19,21,23,24,25)']);
    expect(backend.calls).not.toContain('/rest/v1/tasks');
    expect(backend.calls).not.toContain('/rest/v1/task_responses');
    await page.locator('.calendar-window').first().click();
    await expect(page.locator('.first-task-page')).toBeVisible();
    expect(detailReads).toEqual(['in.(4,7,11,14,17,19,21,23,24,25)', 'in.(1)']);
  } finally { priority.release(); }
});

test('completed priority prefetch is reused and future windows are excluded', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-22T12:00:00+03:00'));
  await mockBackend(page, { lockedAfter: 22 });
  const reads: string[] = [];
  const prefetched = barrier();
  await page.route('**/rest/v1/user_tasks?*', async route => {
    const params = new URL(route.request().url()).searchParams;
    if (params.get('select')?.includes('task:tasks')) reads.push(params.get('task_id') ?? '');
    await route.fallback();
  });
  page.on('response', response => {
    const params = new URL(response.url()).searchParams;
    if (params.get('task_id') === 'in.(4,7,11,14,17,19,21)') prefetched.release();
  });
  await page.goto('/calendar');
  await prefetched.wait;
  // Wait for the response to be applied by the store before opening the window.
  await expect.poll(() => page.evaluate(() => {
    const store = (document.querySelector('#app') as any)?.__vue_app__?.config.globalProperties.$pinia?._s.get('calendar');
    return store?.tasks?.find((task: any) => task.position === 3)?.detailsLoaded;
  })).toBe(true);
  await page.locator('.calendar-window').nth(2).click();
  await expect(page).toHaveURL('/task/3');
  await expect(page.locator('.screen-loader')).toHaveCount(0);
  expect(reads).toEqual(['in.(4,7,11,14,17,19,21)']);
});
