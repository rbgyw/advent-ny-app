import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import MemoryStoryEntry from '../src/components/MemoryStoryEntry.vue';

const photos = [1, 2, 3].map(id => ({ image: `/photo-${id}.webp` }));
function story(images = photos) {
  return mount(MemoryStoryEntry, { props: { name: 'Автор', role: '', text: '', alt: 'Фото', photos: images } });
}
const count = (view: ReturnType<typeof story>) => view.get('.memory-photo-count').text();
const pointer = (x: number, y: number, pointerId = 1) => ({ pointerId, clientX: x, clientY: y, isPrimary: true, button: 0 });

async function swipe(view: ReturnType<typeof story>, dx: number, dy: number, firstMove?: [number, number]) {
  const frame = view.get('.memory-photo-frame');
  await frame.trigger('pointerdown', pointer(100, 100));
  if (firstMove) await frame.trigger('pointermove', pointer(100 + firstMove[0], 100 + firstMove[1]));
  await frame.trigger('pointermove', pointer(100 + dx, 100 + dy));
  await frame.trigger('pointerup', pointer(100 + dx, 100 + dy));
}

describe('memory photo slider', () => {
  it('keeps bounded arrows, dots, counter and current photo in sync', async () => {
    const view = story();
    const previous = view.get<HTMLButtonElement>('.memory-photo-arrow.previous');
    const next = view.get<HTMLButtonElement>('.memory-photo-arrow.next');
    expect(previous.element.disabled).toBe(true);
    expect(count(view)).toBe('1 / 3');
    await next.trigger('click');
    expect(count(view)).toBe('2 / 3');
    expect(view.get('.memory-photo').attributes('src')).toBe('/photo-2.webp');
    expect(view.get('button[aria-current]').attributes('aria-label')).toBe('Фото 2');
    await view.get('button[aria-label="Фото 3"]').trigger('click');
    expect(count(view)).toBe('3 / 3');
    expect(next.element.disabled).toBe(true);
    await previous.trigger('click');
    expect(count(view)).toBe('2 / 3');
  });

  it('hides all navigation and swipe behavior with one or zero photos', async () => {
    for (const images of [photos.slice(0, 1), []]) {
      const view = story(images);
      expect(view.find('.memory-photo-arrow').exists()).toBe(false);
      expect(view.find('.memory-photo-navigation').exists()).toBe(false);
      expect(view.find('.memory-photo-count').exists()).toBe(false);
      expect(view.find('.is-swipeable').exists()).toBe(false);
    }
  });

  it('switches in both directions but never wraps around at the ends', async () => {
    const view = story();
    await swipe(view, 100, 0);
    expect(count(view)).toBe('1 / 3');
    await swipe(view, -100, 5);
    expect(count(view)).toBe('2 / 3');
    await swipe(view, -100, 0);
    await swipe(view, -100, 0);
    expect(count(view)).toBe('3 / 3');
    await swipe(view, 100, 0);
    expect(count(view)).toBe('2 / 3');
  });

  it('ignores a tap, short drag, diagonal pan and vertical-first gesture', async () => {
    const view = story();
    await swipe(view, -8, 0);
    await swipe(view, -80, 100);
    await swipe(view, -100, 10, [2, 25]);
    expect(count(view)).toBe('1 / 3');
    await swipe(view, -100, 0);
    expect(count(view)).toBe('2 / 3');
  });

  it('cancels the drag on pointercancel and ignores unrelated pointers and controls', async () => {
    const view = story();
    const frame = view.get('.memory-photo-frame');
    await frame.trigger('pointerdown', pointer(100, 100));
    await frame.trigger('pointermove', pointer(20, 100));
    await frame.trigger('pointercancel', pointer(20, 100));
    await frame.trigger('pointerup', pointer(0, 100));
    expect(count(view)).toBe('1 / 3');
    await frame.trigger('pointerdown', pointer(100, 100));
    await frame.trigger('pointerup', pointer(0, 100, 2));
    expect(count(view)).toBe('1 / 3');
    await frame.trigger('pointercancel', pointer(100, 100));
    await view.get('.memory-photo-arrow.next').trigger('pointerdown', pointer(100, 100));
    await frame.trigger('pointerup', pointer(0, 100));
    expect(count(view)).toBe('1 / 3');
  });
});
