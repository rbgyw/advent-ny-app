<script setup lang="ts">
import { computed, onMounted, onBeforeUnmount, ref, useId } from 'vue';

type Photo = { image?: string; link?: string };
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
      <div class="memory-photo-frame">
        <a v-if="hasImage && photo.link" :href="photo.link" target="_blank" rel="noopener noreferrer"
          :aria-label="'Открыть фотографию' + (photos.length > 1 ? ' ' + (currentPhoto + 1) : '')">
          <img class="memory-photo" :src="photo.image" :alt="alt" loading="lazy" decoding="async" @error="markBroken(photo.image)" />
        </a>
        <img v-else-if="hasImage" class="memory-photo" :src="photo.image" :alt="alt" loading="lazy" decoding="async" @error="markBroken(photo.image)" />
        <div v-else class="memory-photo-unavailable">
          <p v-if="photo.image" role="status">Не удалось загрузить фотографию.</p>
          <a v-if="photo.link" class="memory-link" :href="photo.link" target="_blank" rel="noopener noreferrer">Открыть фотографию{{ photos.length > 1 ? ' ' + (currentPhoto + 1) : '' }}</a>
        </div>
        <span v-if="photos.length > 1" class="memory-photo-count" aria-live="polite">{{ currentPhoto + 1 }} / {{ photos.length }}</span>
      </div>
      <nav v-if="photos.length > 1" class="memory-photo-navigation" aria-label="Фотографии истории">
        <button v-for="(_, index) in photos" :key="index" type="button" :aria-label="'Фото ' + (index + 1)" :aria-current="index === currentPhoto ? 'true' : undefined"
          @click="currentPhoto = index"><span /></button>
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
.memory-photo-frame a { display: block; border-radius: 12px; }
.memory-photo { display: block; width: auto; max-width: 100%; max-height: 580px; height: auto; margin-inline: auto; object-fit: contain; border-radius: 12px; }
.memory-photo-unavailable { padding: 12px; border: 1px solid var(--dec-border); border-radius: 12px; }
.memory-link { color: var(--dec-red); text-decoration: underline; }
.memory-photo-count { position: absolute; bottom: 8px; right: 12px; background: #fff5e3; border-radius: 20px; padding: 3px 10px; font-size: 11px; line-height: 16px; pointer-events: none; }
.memory-photo-navigation { display: flex; flex-wrap: wrap; justify-content: center; }
.memory-photo-navigation button { border: 0; padding: 0; background: transparent; width: 26px; height: 28px; display: grid; place-items: center; cursor: pointer; }
.memory-photo-navigation button span { width: 6px; height: 6px; border-radius: 50%; background: #ddc6a9; }
.memory-photo-navigation button[aria-current] span { background: var(--dec-red); }
.memory-text { margin: 18px 0 0; white-space: pre-wrap; font: 400 14px/20px 'Advent Inter', sans-serif; display: -webkit-box; -webkit-line-clamp: 5; -webkit-box-orient: vertical; overflow: hidden; }
.memory-text.is-expanded { display: block; overflow: visible; }
.memory-expand { margin-top: 8px; min-height: 36px; border: 0; padding: 0; background: transparent; color: var(--dec-red); font: 700 14px/20px 'Advent Inter', sans-serif; cursor: pointer; }
</style>
