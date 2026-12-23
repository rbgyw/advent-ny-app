<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, useId } from 'vue';

type Photo = { image: string };
const props = defineProps<{ name: string; role: string; text: string; photos: Photo[]; alt: string }>();
const currentPhoto = ref(0);
const brokenImages = ref(new Set<string>());
const photo = computed(() => props.photos[currentPhoto.value]);
const hasImage = computed(() => !!photo.value?.image && !brokenImages.value.has(photo.value.image));
const expanded = ref(false);
const overflows = ref(false);
const story = ref<HTMLParagraphElement>();
const storyId = useId();
let observer: ResizeObserver | undefined;
let gesture: { pointerId: number; x: number; y: number; axis?: 'horizontal' | 'vertical' } | undefined;

function stepPhoto(offset: number) {
  currentPhoto.value = Math.max(0, Math.min(props.photos.length - 1, currentPhoto.value + offset));
}

function startSwipe(event: PointerEvent) {
  if (props.photos.length < 2) return;
  event.stopPropagation();
  // Let a second finger cancel the gesture so pinch-to-zoom stays native.
  if (!event.isPrimary) { gesture = undefined; return; }
  if (event.button !== 0 || (event.target instanceof Element && event.target.closest('button'))) return;
  gesture = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}

function swipeDirection(event: PointerEvent) {
  if (!gesture || gesture.pointerId !== event.pointerId) return;
  const dx = event.clientX - gesture.x;
  const dy = event.clientY - gesture.y;
  // Lock the dominant axis once; a vertical pan must never become a photo swipe.
  if (!gesture.axis && Math.max(Math.abs(dx), Math.abs(dy)) >= 10) {
    gesture.axis = Math.abs(dx) > Math.abs(dy) * 1.25 ? 'horizontal' : 'vertical';
  }
  return { dx, dy, axis: gesture.axis };
}

function moveSwipe(event: PointerEvent) {
  if (props.photos.length > 1) event.stopPropagation();
  if (swipeDirection(event)?.axis === 'horizontal' && event.cancelable) event.preventDefault();
}

function endSwipe(event: PointerEvent) {
  if (props.photos.length > 1) event.stopPropagation();
  const movement = swipeDirection(event);
  if (!movement) return;
  gesture = undefined;
  const width = (event.currentTarget as HTMLElement).getBoundingClientRect().width;
  const threshold = Math.min(64, Math.max(32, width * .16));
  if (movement.axis === 'horizontal' && Math.abs(movement.dx) >= threshold &&
      Math.abs(movement.dx) > Math.abs(movement.dy) * 1.25) {
    stepPhoto(movement.dx < 0 ? 1 : -1);
  }
}

function cancelSwipe(event: PointerEvent) {
  if (props.photos.length > 1) event.stopPropagation();
  if (gesture?.pointerId === event.pointerId) gesture = undefined;
}

function lostCapture(event: PointerEvent) {
  // Moving implicit touch capture from the image to the frame emits a bubbling
  // event on the image; only losing capture of the frame cancels this gesture.
  if (event.target === event.currentTarget) cancelSwipe(event);
}

function measure() {
  const element = story.value;
  if (element && !expanded.value) overflows.value = element.scrollHeight > element.clientHeight + 1;
}
function toggle() { expanded.value = !expanded.value; }
function markBroken(image?: string) { if (image) brokenImages.value.add(image); }
onMounted(() => {
  if (story.value) {
    observer = new ResizeObserver(measure);
    observer.observe(story.value);
    measure();
    void document.fonts?.ready.then(measure);
  }
});
onBeforeUnmount(() => observer?.disconnect());
</script>

<template>
  <section class="memory-story">
    <h4 v-if="name">{{ name }}</h4>
    <p v-if="role" class="memory-role">{{ role }}</p>
    <div v-if="photo" class="memory-gallery">
      <div class="memory-photo-frame" :class="{ 'is-swipeable': photos.length > 1 }"
        @pointerdown="startSwipe" @pointermove="moveSwipe" @pointerup="endSwipe"
        @pointercancel="cancelSwipe" @lostpointercapture="lostCapture">
        <img v-if="hasImage" class="memory-photo" :src="photo.image" :alt="alt" loading="lazy"
          decoding="async" :draggable="photos.length < 2" @error="markBroken(photo.image)" />
        <p v-else class="memory-photo-unavailable" role="status">Не удалось загрузить фотографию.</p>
        <template v-if="photos.length > 1">
          <button type="button" class="memory-photo-arrow previous" aria-label="Предыдущая фотография" title="Назад"
            :disabled="currentPhoto === 0" @click.stop="stepPhoto(-1)"><span aria-hidden="true" /></button>
          <button type="button" class="memory-photo-arrow next" aria-label="Следующая фотография" title="Вперёд"
            :disabled="currentPhoto === photos.length - 1" @click.stop="stepPhoto(1)"><span aria-hidden="true" /></button>
          <span class="memory-photo-count" aria-live="polite">{{ currentPhoto + 1 }} / {{ photos.length }}</span>
        </template>
      </div>
      <nav v-if="photos.length > 1" class="memory-photo-navigation" aria-label="Фотографии истории">
        <button v-for="(_, index) in photos" :key="index" type="button" :aria-label="'Фото ' + (index + 1)" :aria-current="index === currentPhoto ? 'true' : undefined"
          @click.stop="currentPhoto = index"><span /></button>
      </nav>
    </div>
    <p v-if="text" :id="storyId" ref="story" class="memory-text" :class="{ 'is-expanded': expanded }">{{ text }}</p>
    <button v-if="overflows || expanded" class="memory-expand" type="button" :aria-expanded="expanded" :aria-controls="storyId" @click="toggle">
      {{ expanded ? 'Свернуть ↑' : 'Читать полностью ↓' }}
    </button>
  </section>
</template>

<style scoped>
.memory-story { min-width: 0; padding: 18px; color: var(--dec-ink); overflow-wrap: anywhere; }
.memory-story + .memory-story { border-top: 1px solid var(--dec-border); }
.memory-story h4 { margin: 0 0 2px; color: var(--dec-red); font: 700 16px/20px 'Advent Inter', sans-serif; white-space: pre-line; }
.memory-role { margin: 0; font: 400 12px/17px 'Advent Inter', sans-serif; white-space: pre-line; }
.memory-gallery { margin-top: 18px; }
.memory-photo-frame { position: relative; width: fit-content; max-width: 100%; margin-inline: auto; }
.memory-photo { display: block; width: auto; max-width: 100%; max-height: 580px; height: auto; margin-inline: auto; object-fit: contain; border-radius: 12px; }
.memory-photo-frame.is-swipeable { min-width: min(112px, 100%); touch-action: pan-y pinch-zoom; user-select: none; }
.memory-photo-frame.is-swipeable .memory-photo { cursor: grab; -webkit-user-drag: none; }
.memory-photo-frame.is-swipeable .memory-photo:active { cursor: grabbing; }
.memory-photo-unavailable { padding: 12px; border: 1px solid var(--dec-border); border-radius: 12px; }
.is-swipeable .memory-photo-unavailable { min-height: 80px; padding-inline: 54px; }
.memory-photo-arrow { position: absolute; z-index: 1; top: 50%; transform: translateY(-50%); display: grid; place-items: center; box-sizing: border-box; width: 44px; height: 44px; padding: 0; border: 1px solid var(--dec-border); border-radius: 50%; background: rgb(255 245 227 / 94%); color: var(--dec-red); box-shadow: 0 1px 5px rgb(52 27 15 / 16%); cursor: pointer; }
.memory-photo-arrow.previous { left: 6px; }
.memory-photo-arrow.next { right: 6px; }
.memory-photo-arrow span { width: 9px; height: 9px; border-top: 2px solid currentColor; border-right: 2px solid currentColor; transform: rotate(45deg); margin-right: 3px; }
.memory-photo-arrow.previous span { transform: rotate(-135deg); margin-right: 0; margin-left: 3px; }
.memory-photo-arrow:disabled { opacity: .48; cursor: default; }
.memory-photo-count { position: absolute; bottom: 8px; right: 12px; background: #fff5e3; border-radius: 20px; padding: 3px 10px; font-size: 11px; line-height: 16px; pointer-events: none; }
.memory-photo-navigation { display: flex; flex-wrap: wrap; justify-content: center; }
.memory-photo-navigation button { border: 0; padding: 0; background: transparent; width: 26px; height: 28px; display: grid; place-items: center; cursor: pointer; }
.memory-photo-navigation button span { width: 6px; height: 6px; border-radius: 50%; background: #ddc6a9; }
.memory-photo-navigation button[aria-current] span { background: var(--dec-red); }
.memory-text { margin: 18px 0 0; white-space: pre-wrap; font: 400 14px/20px 'Advent Inter', sans-serif; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
.memory-text.is-expanded { display: block; overflow: visible; }
.memory-expand { margin-top: 8px; min-height: 36px; border: 0; padding: 0; background: transparent; color: var(--dec-red); font: 700 14px/20px 'Advent Inter', sans-serif; cursor: pointer; }
</style>
