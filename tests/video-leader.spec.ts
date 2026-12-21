import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mockBackend } from './fixture';

const videos = JSON.parse(readFileSync('public/collections/videos.json', 'utf8')) as Array<{ id: string; title: string; videoUrl: string }>;

for (const width of [320, 1440]) {
  test(`day 22 shows one shared leader and autoplays uncropped real videos at ${width}px`, async ({ page }) => {
    test.setTimeout(120_000);
    await page.setViewportSize({ width, height: 900 });
    await page.clock.setFixedTime(new Date('2026-12-22T12:00:00Z'));
    const backend = await mockBackend(page);
    const votes: { video_id: string; liked: boolean }[] = [];
    const ranking = videos.map((video, index) => ({ video_id: video.id, likes: index === 1 ? 20 : 6 }));
    const state = () => ({ votes, ranking, total_videos: videos.length, complete: votes.length === videos.length });
    await page.route('**/rest/v1/rpc/get_advent_video_state', route => route.fulfill({ json: state() }));
    await page.route('**/rest/v1/rpc/vote_advent_video', async route => {
      const body = route.request().postDataJSON();
      expect(body.p_task_id).toBe(22);
      expect(body.p_video_id).toBe(videos[votes.length]!.id);
      votes.push({ video_id: body.p_video_id, liked: body.p_liked });
      if (body.p_liked) ranking.find(row => row.video_id === body.p_video_id)!.likes++;
      if (votes.length === videos.length) {
        backend.completed.add(22);
        backend.responses[22] = { voted: true };
      }
      await route.fulfill({ json: state() });
    });
    await page.goto('/task/22');
    await expect(page.getByRole('heading', { name: 'Свет, камера, контент!' })).toBeVisible();
    await expect(page.getByText('По итогам голосования здесь появится ролик, набравший больше всего лайков.', { exact: false })).toBeVisible();

    for (const [index, item] of videos.entries()) {
      await expect(page.locator('.video-counter')).toHaveText(`Видео ${index + 1} из ${videos.length}`);
      const player = page.locator('.video-portrait video');
      await expect(player).toHaveAttribute('src', new RegExp(item.videoUrl + '$'));
      await player.scrollIntoViewIfNeeded();
      await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.videoWidth > 0 && el.videoHeight > 0), { timeout: 20_000 }).toBe(true);
      await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime > 0), { timeout: 10_000 }).toBe(true);
      await expect(player).toHaveAttribute('controls', '');
      expect(await player.evaluate((el: HTMLVideoElement) => el.loop)).toBe(false);
      if (await player.evaluate((el: HTMLVideoElement) => el.muted)) {
        await page.getByRole('button', { name: 'Включить звук' }).click();
        await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.muted)).toBe(false);
      }
      const geometry = await player.evaluate((el: HTMLVideoElement) => {
        const { width, height } = el.getBoundingClientRect();
        const frame = el.parentElement!.getBoundingClientRect();
        return {
          aspectError: Math.abs(width / height - el.videoWidth / el.videoHeight),
          fillsFrame: Math.abs(frame.width - width) < 1 && Math.abs(frame.height - height) < 1,
          objectFit: getComputedStyle(el).objectFit,
        };
      });
      expect(geometry.aspectError).toBeLessThan(0.005);
      expect(geometry.fillsFrame).toBe(true);
      expect(geometry.objectFit).toBe('contain');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (index === 0) {
        await page.screenshot({ path: test.info().outputPath('video-full-frame.png') });
        // Reach the real end of the video without waiting for the whole clip.
        await player.evaluate((el: HTMLVideoElement) => { el.currentTime = el.duration - 0.3; });
        await expect.poll(() => player.evaluate((el: HTMLVideoElement) => el.ended), { timeout: 10_000 }).toBe(true);
        await page.waitForTimeout(500);
        expect(await player.evaluate((el: HTMLVideoElement) => el.ended && el.paused)).toBe(true);
        expect(votes).toHaveLength(0);
        await expect(page.locator('.video-counter')).toHaveText(`Видео 1 из ${videos.length}`);
      }
      await page.getByRole('button', { name: index % 2 === 0 ? /Понравилось/ : 'Пропустить' }).click();
    }

    await expect(page.getByRole('heading', { name: 'Лидер голосования' })).toBeVisible();
    await expect(page.locator('.video-rank-row')).toHaveCount(1);
    await expect(page.locator('.video-rank-title')).toHaveText(videos[1]!.title);
    await expect(page.locator('.video-rank-likes')).toHaveText('20 ❤');
    await expect(page.locator('.video-summary')).toHaveText('Вам понравилось 2 из 4 видео.');
    await page.screenshot({ path: test.info().outputPath('one-video-leader.png'), fullPage: true });
    await page.reload();
    await expect(page.locator('.video-rank-row')).toHaveCount(1);
    await expect(page.locator('.video-rank-title')).toHaveText(videos[1]!.title);
    expect(votes).toHaveLength(videos.length);
    // A changed global ranking replaces the current leader, never adds a second row.
    ranking[2]!.likes = 30;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('.video-rank-title')).toHaveText(videos[2]!.title);
    await expect(page.locator('.video-rank-row')).toHaveCount(1);
  });
}
