import { describe, expect, it } from 'vitest';
import { hasCompletedMandatoryCalendarDays, mandatoryCalendarDays } from '../src/utils/calendar';
import { collectionLocalImage, shuffledCollection } from '../src/utils/collection';

describe('mandatory completion banner', () => {
  const owner = 'first-account';
  function state() {
    return { currentUserId: owner, loading: false, loadedAt: 1, error: null as string | null,
      tasks: mandatoryCalendarDays.map(position => ({ position, task_id: position + 100, user_id: owner, status: 'completed' as 'completed' | 'in_progress' | 'not_started' })) };
  }
  it('counts completed positions, not task IDs, including the 6/7 to 7/7 transition', () => {
    const value = state();
    value.tasks[1]!.status = 'in_progress';
    expect(hasCompletedMandatoryCalendarDays(value, owner)).toBe(false);
    value.tasks[1]!.status = 'completed';
    expect(hasCompletedMandatoryCalendarDays(value, owner)).toBe(true);
    expect(hasCompletedMandatoryCalendarDays({...value, tasks: value.tasks.slice(1)}, owner)).toBe(false);
  });
  it('never shows during loading, failed load, logout or account change', () => {
    const value = state();
    expect(hasCompletedMandatoryCalendarDays({...value, loading: true}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, loadedAt: 0}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, error: 'failed'}, owner)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(value, undefined)).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(value, 'second-account')).toBe(false);
    expect(hasCompletedMandatoryCalendarDays({...value, currentUserId: 'second-account'}, 'second-account')).toBe(false);
    expect(hasCompletedMandatoryCalendarDays(state(), owner)).toBe(true);
  });
});
it('shuffles without changing the source or losing items', () => {
  const original = [1, 2, 3, 4];
  expect(shuffledCollection(original, () => 0)).toEqual([2, 3, 4, 1]);
  expect(original).toEqual([1, 2, 3, 4]);
  expect(shuffledCollection(original, () => 0.99)).toEqual(original);
});

describe('published collection data', () => {
  it('contains all 76 stories in 62 cards with their 93 local images and 57 films', async () => {
    const { readFileSync, existsSync } = await import('node:fs');
    const root = 'public/collections/';
    const memories = JSON.parse(readFileSync(root + 'memories.json', 'utf8'));
    const movies = JSON.parse(readFileSync(root + 'movies.json', 'utf8'));
    const entries = memories.flatMap((card: { entries: unknown[] }) => card.entries);
    expect(memories).toHaveLength(62);
    expect(entries).toHaveLength(76);
    expect(entries.flatMap((entry: { photos: string[] }) => entry.photos)).toHaveLength(93);
    expect(movies).toHaveLength(57);
    expect(movies.slice(7, 11).map((movie: { title: string }) => movie.title)).toEqual([
      'Елки 1,2,3',
      'Карнавальная ночь',
      'Операция «Ы» и другие приключения Шурика',
      'Клаус',
    ]);
    for (const entry of entries) {
      expect(entry).not.toHaveProperty('photoLinks');
      expect(entry.photos.every((path: string) => path && existsSync(root + path))).toBe(true);
      expect(entry.photos.every((path: string) => path.startsWith('images/final-december/'))).toBe(true);
    }
    for (const movie of movies) {
      expect(movie.title).toBeTruthy();
      expect(movie.imageUrl && existsSync(root + movie.imageUrl)).toBe(true);
      expect(movie).not.toHaveProperty('sourceUrl');
      expect(movie.imageUrl).toMatch(/^images\/final-december\//);
    }
  });
});

it('rejects external images in the final collections, including old disk URLs', () => {
  const source = new URL('https://advent.example/collections/memories.json');
  expect(collectionLocalImage('images/photo.webp', source)).toBe('https://advent.example/collections/images/photo.webp');
  expect(collectionLocalImage('https://disk.yandex.ru/i/example', source)).toBeUndefined();
  expect(collectionLocalImage('//other.example/photo.webp', source)).toBeUndefined();
});
