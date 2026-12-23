import { test, expect, type Locator, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockBackend } from './fixture';

type Memory = { name: string; text: string; photos: string[] };
const memories = JSON.parse(readFileSync('public/collections/memories.json', 'utf8')) as Array<{ entries: Memory[] }>;
const updatedCard = memories.findIndex(card => card.entries.some(entry => entry.photos.some(photo => photo.endsWith('memory-04-01-03.webp'))));
const updatedEntry = memories[updatedCard]!.entries.findIndex(entry => entry.photos.some(photo => photo.endsWith('memory-04-01-03.webp')));
const cardCounter = (page: Page) => page.locator('.collection-navigation output');
const nextCard = (page: Page) => page.getByRole('button', { name: 'Следующая карточка', exact: true });
const previousCard = (page: Page) => page.getByRole('button', { name: 'Предыдущая карточка', exact: true });
const previousPhoto = (entry: Locator) => entry.getByRole('button', { name: 'Предыдущая фотография', exact: true });
const nextPhoto = (entry: Locator) => entry.getByRole('button', { name: 'Следующая фотография', exact: true });
const counter = (entry: Locator) => entry.locator('.memory-photo-count');
const story = (page: Page, index = 0) => page.locator('.memory-story').nth(index);

async function openMemories(page: Page, tap = false) {
  await page.clock.setFixedTime(new Date('2026-12-24T12:00:00Z'));
  const backend = await mockBackend(page, { realCollections: true, dateAtPosition: day => '2026-12-' + String(day).padStart(2, '0') });
  // Preserve the published order rather than randomizing the test fixture.
  await page.addInitScript(() => { Math.random = () => .999999; });
  await page.goto('/task/23');
  await expect(cardCounter(page)).toHaveText(`1 из ${memories.length}`);
  await expect.poll(() => backend.completed.has(23)).toBe(true);
  // Every entry in the first card has one photo; none may show photo controls.
  await expect(page.locator('.memory-story')).toHaveCount(memories[0]!.entries.length);
  await expect(page.locator('.memory-photo-arrow, .memory-photo-navigation, .memory-photo-count')).toHaveCount(0);
  if (tap) await nextCard(page).tap(); else await nextCard(page).click();
  await expect(cardCounter(page)).toHaveText(`2 из ${memories.length}`);
  return backend;
}

async function expectPhoto(entry: Locator, memory: Memory, index: number) {
  await expect(counter(entry)).toHaveText(`${index + 1} / ${memory.photos.length}`);
  await expect(entry.getByRole('button', { name: `Фото ${index + 1}`, exact: true })).toHaveAttribute('aria-current', 'true');
  await expect(entry.locator('.memory-photo-navigation button[aria-current]')).toHaveCount(1);
  const image = entry.locator('img.memory-photo');
  await expect(image).toBeVisible();
  await image.scrollIntoViewIfNeeded();
  await expect.poll(() => image.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  expect(new URL((await image.getAttribute('src'))!).pathname).toBe('/collections/' + memory.photos[index]);
}

async function checkGeometry(entry: Locator) {
  const frame = entry.locator('.memory-photo-frame');
  await frame.scrollIntoViewIfNeeded();
  await expect(previousPhoto(entry)).toBeVisible();
  await expect(nextPhoto(entry)).toBeVisible();
  // Read all geometry in one synchronous layout snapshot. Native touch
  // scrolling can move the viewport between separate Playwright calls.
  const { rect, left, right, width, fitsViewport } = await frame.evaluate(element => {
    const box = (node: Element) => node.getBoundingClientRect().toJSON() as DOMRect;
    return {
      rect: box(element),
      left: box(element.querySelector('.memory-photo-arrow.previous')!),
      right: box(element.querySelector('.memory-photo-arrow.next')!),
      width: innerWidth,
      fitsViewport: document.documentElement.scrollWidth <= innerWidth,
    };
  });
  expect(left.x).toBeGreaterThanOrEqual(rect.x);
  expect(right.x + right.width).toBeLessThanOrEqual(rect.x + rect.width + 1);
  expect(left.x + left.width).toBeLessThanOrEqual(right.x);
  for (const button of [left, right]) {
    expect(button.width).toBeGreaterThanOrEqual(44);
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.x).toBeGreaterThanOrEqual(0);
    expect(button.x + button.width).toBeLessThanOrEqual(width + 1);
    expect(Math.abs(button.y + button.height / 2 - rect.y - rect.height / 2)).toBeLessThan(2);
  }
  expect(fitsViewport).toBe(true);
}

async function swipeCoordinates(page: Page, entry: Locator, direction: 'left' | 'right') {
  const frame = entry.locator('.memory-photo-frame');
  await frame.scrollIntoViewIfNeeded();
  const rect = (await frame.boundingBox())!;
  const top = Math.max(0, rect.y);
  const bottom = Math.min(page.viewportSize()!.height, rect.y + rect.height);
  // Use the top quarter of the picture, away from the arrow hit targets.
  const y = top + Math.min((bottom - top) / 4, rect.height / 4);
  return { x: rect.x + rect.width * (direction === 'left' ? .8 : .2), y, dx: rect.width * (direction === 'left' ? -.6 : .6) };
}

async function touchDrag(page: Page, x: number, y: number, dx: number, dy: number) {
  const cdp = await page.context().newCDPSession(page);
  try {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y, id: 1 }] });
    for (let i = 1; i <= 8; i++) {
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 8, y: y + dy * i / 8, id: 1 }] });
    }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  } finally { await cdp.detach(); }
}

async function verifyNewPhotos(page: Page, tap: boolean) {
  // The added files belong to card 4; select it using only outer card navigation.
  for (let card = 1; card < updatedCard; card++) {
    if (tap) await nextCard(page).tap(); else await nextCard(page).click();
  }
  await expect(cardCounter(page)).toHaveText(`${updatedCard + 1} из ${memories.length}`);
  const entry = story(page, updatedEntry);
  const memory = memories[updatedCard]!.entries[updatedEntry]!;
  expect(memory.photos).toHaveLength(3);
  await expect(entry.locator('h4')).toHaveText(memory.name);
  await expect(entry.locator('.memory-text')).toHaveText(memory.text);
  for (let i = 0; i < memory.photos.length; i++) {
    await expectPhoto(entry, memory, i);
    await checkGeometry(entry);
    if (i < memory.photos.length - 1) {
      if (tap) await nextPhoto(entry).tap(); else await nextPhoto(entry).click();
    }
    await expect(cardCounter(page)).toHaveText(`${updatedCard + 1} из ${memories.length}`);
  }
  await expect(nextPhoto(entry)).toBeDisabled();
  await page.screenshot({ path: test.info().outputPath('updated-memory-gallery.png') });
  if (tap) {
    await previousCard(page).tap();
    await nextCard(page).tap();
  } else {
    await previousCard(page).click();
    await nextCard(page).click();
  }
  // Switching whole cards re-mounts the gallery at its first photo.
  await expectPhoto(story(page, updatedEntry), memory, 0);
}

test('memory slider desktop: arrows, dots, mouse dragging, boundaries and separate cards', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const backend = await openMemories(page);
  const entry = story(page);
  const memory = memories[1]!.entries[0]!;
  await expectPhoto(entry, memory, 0);
  await expect(previousPhoto(entry)).toBeDisabled();
  await nextPhoto(entry).click();
  await expectPhoto(entry, memory, 1);
  await previousPhoto(entry).click();
  await expectPhoto(entry, memory, 0);
  for (const direction of ['left', 'right'] as const) {
    const { x, y, dx } = await swipeCoordinates(page, entry, direction);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y, { steps: 8 });
    await page.mouse.up();
    await expectPhoto(entry, memory, direction === 'left' ? 1 : 0);
    await expect(cardCounter(page)).toHaveText(`2 из ${memories.length}`);
  }
  await entry.getByRole('button', { name: 'Фото 3', exact: true }).click();
  await expectPhoto(entry, memory, 2);
  await expect(nextPhoto(entry)).toBeDisabled();
  await checkGeometry(entry);
  await verifyNewPhotos(page, false);
  expect(backend.calls.filter(path => path.endsWith('/save_task_progress'))).toHaveLength(1);
});

test.describe('mobile touch', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const width of [320, 393]) {
    test(`memory slider touch at ${width}px: both swipes, taps and native vertical scrolling`, async ({ page }) => {
      await page.setViewportSize({ width, height: 852 });
      const backend = await openMemories(page, true);
      const entry = story(page);
      const memory = memories[1]!.entries[0]!;
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      await expectPhoto(entry, memory, 0);
      await expect(previousPhoto(entry)).toBeDisabled();
      for (const direction of ['left', 'right'] as const) {
        const { x, y, dx } = await swipeCoordinates(page, entry, direction);
        await touchDrag(page, x, y, dx, 0);
        await expectPhoto(entry, memory, direction === 'left' ? 1 : 0);
        await expect(cardCounter(page)).toHaveText(`2 из ${memories.length}`);
      }
      // Chromium suppresses accidental taps briefly after a swipe. Start the
      // next independent touch gesture after its native suppression interval.
      await page.waitForTimeout(500);
      await nextPhoto(entry).tap();
      await expectPhoto(entry, memory, 1);
      await entry.getByRole('button', { name: 'Фото 3', exact: true }).tap();
      await expectPhoto(entry, memory, 2);
      await expect(nextPhoto(entry)).toBeDisabled();
      const edge = await swipeCoordinates(page, entry, 'left');
      await touchDrag(page, edge.x, edge.y, edge.dx, 0);
      await expectPhoto(entry, memory, 2);
      // A real vertical touch gesture must move the page instead of changing photos.
      const frame = entry.locator('.memory-photo-frame');
      await frame.evaluate(element => element.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' }));
      const box = (await frame.boundingBox())!;
      const before = await page.evaluate(() => ({ top: window.scrollY, max: document.documentElement.scrollHeight - innerHeight }));
      const dy = before.max - before.top >= 120 ? -100 : 100;
      const y = Math.max(125, Math.min(727, box.y + box.height / 2));
      await touchDrag(page, box.x + box.width / 2, y, 0, dy);
      await expect.poll(() => page.evaluate(() => window.scrollY)).not.toBe(before.top);
      await expect(counter(entry)).toHaveText('3 / 3');
      await expect(cardCounter(page)).toHaveText(`2 из ${memories.length}`);
      await checkGeometry(entry);
      // Allow the native vertical pan and its tap suppression to end as well.
      await page.waitForTimeout(500);
      await verifyNewPhotos(page, true);
      expect(backend.calls.filter(path => path.endsWith('/save_task_progress'))).toHaveLength(1);
    });
  }
});
