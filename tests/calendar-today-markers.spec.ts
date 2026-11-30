import { expect, test } from '@playwright/test';
import { mockBackend } from './fixture';

for (const width of [320, 393, 551, 640, 1440, 2560]) {
  test(`today markers follow the window glass and preserve foreground artwork at ${width}px`, async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-11-30T12:00:00Z'));
    const backend = await mockBackend(page);
    await page.setViewportSize({ width, height: 1100 });
    await page.goto('/calendar');
    await expect(page.locator('.calendar-canvas')).toHaveAttribute('data-house', 'ready');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.calendar-today-marker')).toHaveCount(0);
    const desktop = width >= 640;
    const selectors = desktop ? ['.desktop-house-foreground', '.desktop-house-bow']
      : ['[data-figma-node="10:3161"] img', '[data-figma-node="10:3106"] img'];
    const before = await Promise.all(selectors.map(selector => page.locator(selector).screenshot({ scale: 'css' })));
    // Multiple windows can share a date in test calendars. Include every window,
    // both desktop ground-floor shapes, and the entrance in the regression.
    backend.options.dateAtPosition = () => '2026-11-30';
    await page.reload();
    await expect(page.locator('.calendar-canvas')).toHaveAttribute('data-house', 'ready');
    await page.evaluate(() => document.fonts.ready);
    await expect(page.locator('.calendar-window[aria-current="date"]')).toHaveCount(25);
    await expect(page.locator('.calendar-today-marker')).toHaveCount(25);
    await expect(page.locator('.calendar-window .calendar-today-marker')).toHaveCount(0);

    const mismatches = await page.locator('.calendar-today-marker:not([data-day="25"])').evaluateAll(async (markers, desktop) => {
      const sources = new Map<string, Promise<Document>>();
      const errors: string[] = [];
      for (const marker of markers) {
        const image = (desktop ? marker.parentElement!.querySelector('img')
          : marker.parentElement!.querySelector('[data-name$="-glass"] img')) as HTMLImageElement;
        if (!sources.has(image.src)) sources.set(image.src, fetch(image.src).then(response => response.text()).then(svg => new DOMParser().parseFromString(svg, 'image/svg+xml')));
        const source = await sources.get(image.src)!;
        const glass = desktop ? [...source.querySelectorAll('path')].find(path => path.getAttribute('fill')?.startsWith('url(#paint2_linear_'))! : source.querySelector('path')!;
        const outline = marker.querySelector('svg')!;
        if (outline.querySelector('path')!.getAttribute('d') !== glass.getAttribute('d') || outline.getAttribute('viewBox') !== source.documentElement.getAttribute('viewBox')) errors.push(`${marker.getAttribute('data-day')}: contour`);
        const artBounds = image.getBoundingClientRect(), outlineBounds = outline.getBoundingClientRect();
        if ((['x', 'y', 'width', 'height'] as const).some(key => Math.abs(artBounds[key] - outlineBounds[key]) > .05)) errors.push(`${marker.getAttribute('data-day')}: alignment`);
      }
      return errors;
    }, desktop);
    expect(mismatches).toEqual([]);
    await expect(page.locator('.calendar-today-marker[data-day="25"] svg')).toBeVisible();

    for (const [index, selector] of selectors.entries()) {
      const decoration = page.locator(selector);
      const after = await decoration.screenshot({ scale: 'css' });
      const differences = await decoration.evaluate(async (element, { before, after }) => {
        const decode = async (encoded: string) => {
          const image = new Image(); image.src = `data:image/png;base64,${encoded}`; await image.decode();
          const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height;
          const context = canvas.getContext('2d')!; context.drawImage(image, 0, 0);
          return { canvas, context, data: context.getImageData(0, 0, canvas.width, canvas.height).data };
        };
        const [a, b] = await Promise.all([decode(before), decode(after)]);
        a.context.clearRect(0, 0, a.canvas.width, a.canvas.height);
        a.context.drawImage(element as HTMLImageElement, 0, 0, a.canvas.width, a.canvas.height);
        const mask = a.context.getImageData(0, 0, a.canvas.width, a.canvas.height).data;
        let changed = 0, opaque = 0;
        for (let i = 0; i < mask.length; i += 4) {
          // The source WebP's solid areas decode with alpha 254 in Chromium.
          if (mask[i + 3]! < 254) continue;
          // Exclude antialiased edges: fractional scene scaling can move a
          // screenshot's pixel grid slightly relative to the source alpha mask.
          const x = (i / 4) % a.canvas.width, y = Math.floor(i / 4 / a.canvas.width);
          if (x < 2 || y < 2 || x >= a.canvas.width - 2 || y >= a.canvas.height - 2) continue;
          let interior = true;
          for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
            if (mask[((y + dy) * a.canvas.width + x + dx) * 4 + 3]! < 254) interior = false;
          }
          if (!interior) continue;
          opaque++;
          if ([0, 1, 2].some(channel => Math.abs(a.data[i + channel]! - b.data[i + channel]!) > 3)) changed++;
        }
        return { changed, opaque };
      }, { before: before[index]!.toString('base64'), after: after.toString('base64') });
      expect(differences.opaque).toBeGreaterThan(100);
      expect(differences.changed, `${selector}: markers must not paint over decorations`).toBe(0);
    }
    await page.screenshot({ path: test.info().outputPath('today-markers.png'), fullPage: true });
  });
}
