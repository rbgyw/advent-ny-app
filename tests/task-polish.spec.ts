import { expect, test } from '@playwright/test';
import { mockBackend, userId } from './fixture';
import { mandatoryCalendarDays } from '../src/utils/calendar';
import { guidingStars } from '../src/content/guiding-star';
import { createGuidingStarProgress } from '../src/utils/guiding-star';

for (const width of [393, 1440]) {
  test(`review marks are gray until server completion at ${width}px`, async ({ page }) => {
    const backend = await mockBackend(page);
    backend.responses[7] = { level: 'advanced', submitted_for_review: true };
    backend.responses[17] = { submitted_for_review: true };
    await page.setViewportSize({ width, height: 900 });
    await page.goto('/calendar');
    const sport = page.locator('.calendar-window').nth(6);
    await expect(sport).toHaveAccessibleName(/На проверке/);
    await expect(sport.locator('.calendar-review')).toHaveCSS('filter', 'grayscale(1)');
    await expect(sport.locator('.calendar-completed')).toHaveCount(0);
    const photoRepeat = page.locator('.calendar-window').nth(16);
    await expect(photoRepeat).toHaveAccessibleName(/Открыть задание/);
    await expect(photoRepeat.locator('.calendar-review, .calendar-completed')).toHaveCount(0);
    await sport.click();
    await expect(page.getByText('На проверке', { exact: true })).toBeVisible();
    await page.goto('/calendar');
    // Simulate the only authoritative transition: updated server assignments.
    backend.completed.add(7); backend.completed.add(17);
    await page.reload();
    for (const day of [7, 17]) {
      const window = page.locator('.calendar-window').nth(day - 1);
      await expect(window).toHaveAccessibleName(/Выполнено/);
      await expect(window.locator('.calendar-review')).toHaveCount(0);
      await expect(window.locator('.calendar-completed')).toHaveCount(1);
    }
    expect(backend.calls.some(path => path.endsWith('/save_task_progress'))).toBe(false);
  });
}

test('rules and crossword copy match the requested wording and emphasis', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/rules');
  await expect(page.locator('.rules-card strong').filter({ hasText: 'С 1 по 25 декабря' })).toHaveCSS('font-weight', '700');
  await page.goto('/task/3');
  await expect(page.locator('.crossword-rules li').nth(1)).toContainText('Введите загаданное слово в поле ответа и нажмите кнопку «Вставить в сетку».');
});

for (const day of mandatoryCalendarDays) {
  test(`mandatory task ${day} has a separate highlighted note`, async ({ page }) => {
    await mockBackend(page);
    await page.goto(`/task/${day}`);
    const note = page.locator('p.mandatory-task-note');
    const copy = note.getByText('Это обязательное задание для получения подарка.', { exact: true });
    const star = note.locator('[aria-hidden="true"]');
    await expect(copy).toBeVisible();
    await expect(copy).toHaveCSS('font-weight', '700');
    await expect(star).toHaveText('*');
    await expect(star).toHaveCSS('color', 'rgb(167, 40, 11)');
    for (const width of [320, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      const gap = await note.evaluate(el => el.getBoundingClientRect().top - el.previousElementSibling!.getBoundingClientRect().bottom);
      expect(gap).toBeGreaterThanOrEqual(16);
    }
  });
}

for (const reduced of [false, true]) {
  test(`wizard card moves to its country and lifts (reduced motion: ${reduced})`, async ({ page }) => {
    const backend = await mockBackend(page);
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await page.goto('/task/15');
    await expect(page.getByText('Когда расставите всё по местам, нажмите кнопку «Проверить пары».', { exact: true })).toBeVisible();
    const countries = page.locator('.frost-pairs > div').first();
    const wizards = page.locator('.frost-wizards');
    await countries.getByRole('button', { name: 'Азербайджан', exact: true }).click();
    await wizards.getByRole('button', { name: 'Шахта Баба (Şaxta Baba)', exact: true }).click();
    const paired = wizards.getByRole('button', { name: 'Шахта Баба (Şaxta Baba)', exact: true });
    await expect(wizards.getByRole('button').first()).toHaveText('Шахта Баба (Şaxta Baba)');
    if (reduced) await expect(paired).toHaveCSS('animation-name', 'none');
    else await expect(paired).toHaveCSS('animation-name', /^frost-card-lift(?:-[a-z0-9]+)?$/);
    expect(new Set(await wizards.getByRole('button').allTextContents()).size).toBe(4);
    for (const [country, wizard] of [['Казахстан', 'Аяз Ата (Ayaz Ata)'], ['Узбекистан', 'Корбобо (Qor Bobo)'], ['Венесуэла', 'Сан-Николас (San Nicolás)']]) {
      await countries.getByRole('button', { name: country, exact: true }).click();
      await wizards.getByRole('button', { name: wizard, exact: true }).click();
    }
    await page.getByRole('button', { name: 'Проверить пары', exact: true }).click();
    await expect.poll(() => backend.completed.has(10)).toBe(true);
    expect(backend.responses[10]).toEqual({ solved: true });
  });

  test(`found star celebrates only the discovery (reduced motion: ${reduced})`, async ({ page }) => {
    const backend = await mockBackend(page);
    await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });
    await page.goto('/task/20');
    const progress = createGuidingStarProgress(`${userId}:20`, guidingStars.map(star => star.id));
    await page.locator(`[data-star-id="${progress.targetStarId}"]`).click();
    if (reduced) {
      await expect(page.locator('.guiding-search.is-celebrating')).toHaveCount(0);
    } else {
      const celebration = page.locator('.guiding-search.is-celebrating');
      await expect(celebration).toBeVisible();
      await expect(page.locator('.guiding-result')).toHaveCount(0);
      await expect(celebration.locator('.guiding-star-image')).toHaveCount(24);
      await expect(celebration.locator('.is-guiding .guiding-star-art')).toHaveCSS('animation-name', /^guiding-discovery(?:-[a-z0-9]+)?$/);
      await page.screenshot({ path: test.info().outputPath('star-discovery.png'), fullPage: true });
    }
    await expect(page.getByRole('heading', { name: 'Ваша звезда найдена!' })).toBeVisible();
    const star = page.locator('.guiding-dialog-star');
    await expect(star).toHaveClass(/is-found/);
    if (reduced) await expect(star).toHaveCSS('animation-name', 'none');
    else await expect(star).toHaveCSS('animation-name', /^guiding-star-found(?:-[a-z0-9]+)?, guiding-star-glow(?:-[a-z0-9]+)?$/);
    expect(backend.completed.has(20)).toBe(false);
    await page.getByRole('button', { name: 'Загадать желание', exact: true }).click();
    await expect.poll(() => backend.completed.has(20)).toBe(true);
    await expect(star).not.toHaveClass(/is-found/);
    await page.reload();
    await expect(page.locator('.guiding-dialog-star')).not.toHaveClass(/is-found/);
  });
}

test('wish confirmation preserves the form on failure and removes the extra result caption', async ({ page }) => {
  const backend = await mockBackend(page, { failSave: true });
  await page.goto('/task/13');
  await page.getByRole('button', { name: 'Запустить снегопад', exact: true }).click();
  await page.getByRole('button', { name: 'Желание загадано', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page.locator('.wish-snow')).toBeVisible();
  expect(backend.completed.has(13)).toBe(false);
  backend.options.failSave = false;
  await page.getByRole('button', { name: 'Желание загадано', exact: true }).click();
  await expect(page.locator('main')).toHaveAttribute('data-stage', 'accepted');
  await expect(page.getByText('Пусть задуманное сбудется!', { exact: true })).toHaveCount(0);
  await expect(page.locator('.wish-snow')).toHaveCount(0);
  await page.reload();
  await expect(page.getByText('Пусть задуманное сбудется!', { exact: true })).toHaveCount(0);
});

test('holiday recipes show all fillings and nutrition for each fruit combination', async ({ page }) => {
  await mockBackend(page);
  await page.goto('/task/18');
  const next = page.getByRole('button', { name: 'Следующий рецепт' });
  const open = page.getByRole('button', { name: /Открыть рецепт/ });
  const variants = page.locator('#holiday-recipe details');
  for (let i = 0; i < 4; i++) await next.click();
  await open.click();
  await expect(variants.locator('summary')).toHaveText(['С грибами', 'С красной рыбой', 'С сыром и зеленью']);
  await expect(variants.locator('ol li')).toHaveCount(3);
  await next.click();
  await open.click();
  await expect(variants.locator('summary')).toHaveText(['«Новогодняя классика»', '«Зимняя нежность»', '«Яркий цитрус»']);
  await expect(variants.locator('p')).toHaveText([
    'КБЖУ на 1 канапе: 24 / 0,4 / 0,1 / 5,5',
    'КБЖУ на 1 канапе: 30 / 0,3 / 0,1 / 7',
    'КБЖУ на 1 канапе: 20 / 0,3 / 0,1 / 4,5',
  ]);
  await expect(variants.locator('ol li')).toHaveCount(14);
});
