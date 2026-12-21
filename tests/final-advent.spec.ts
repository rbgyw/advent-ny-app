import { test, expect } from '@playwright/test';
import { mockBackend, taskIdAtPosition } from './fixture';
import { mandatoryCalendarDays } from '../src/utils/calendar';

for (const width of [320, 1440]) {
  test(`7/7 uses completed positions and survives reload at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const backend = await mockBackend(page);
    for (const day of mandatoryCalendarDays) if (day !== 7) backend.completed.add(taskIdAtPosition(day));
    backend.responses[7] = { submitted_for_review: true, level: 'team' };
    await page.goto('/calendar');
    await expect(page.locator('.calendar-review')).toHaveCount(1);
    await expect(page.locator('.calendar-mandatory-complete')).toHaveCount(0);
    backend.completed.add(7);
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect(page.locator('.calendar-mandatory-complete')).toBeVisible();
    await page.reload();
    await expect(page.locator('.calendar-mandatory-complete')).toBeVisible();
    await page.reload();
    await expect(page.locator('.calendar-mandatory-complete')).toBeVisible();
  });
  test(`collections keep long text and navigation inside the viewport at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const backend = await mockBackend(page);
    const long = 'Длинное воспоминание '.repeat(60);
    await page.route('**/collections/memories.json', route => route.fulfill({ json: [{title: 'Событие', entries: [{name:'Автор', role:'Должность', text:long, photoLinks:['https://example.test/photo']}] }] }));
    await page.route('**/collections/movies.json', route => route.fulfill({ json: [{title:'Первый фильм', comment:long, sourceUrl:'https://example.test/poster'}, {title:'Второй фильм'}] }));
    await page.goto('/task/23');
    await expect(page.locator('.memory-story')).toContainText(long.trim());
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
}
