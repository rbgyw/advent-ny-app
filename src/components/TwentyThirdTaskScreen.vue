<script setup lang="ts">
import { ref } from 'vue';
import DecemberTaskLayout from './DecemberTaskLayout.vue';
import DecemberCollection from './DecemberCollection.vue';
import { collectionImage, collectionLinks, collectionRecord, collectionText } from '../utils/collection';
import type { DecemberTaskProps, DecemberTaskEvents } from '../types/december';

const props = defineProps<DecemberTaskProps>();
const emit = defineEmits<Pick<DecemberTaskEvents, 'back' | 'retry' | 'save'>>();
const brokenImages = ref(new Set<string>());

function parseMemory(value: unknown, source: URL) {
  const item = collectionRecord(value);
  const entries = Array.isArray(item.entries) ? item.entries.map(collectionRecord) : [item];
  if (!entries.length) throw new Error('Expected at least one memory');
  return {
    title: collectionText(item.title),
    entries: entries.map(entry => {
      const photo = collectionImage(entry.photoUrl, source);
      const photos = [...(photo ? [photo] : []), ...collectionLinks(entry.photos, source)];
      const links = collectionLinks(entry.photoLinks, source);
      const name = collectionText(entry.name);
      const role = collectionText(entry.role);
      const text = collectionText(entry.text);
      if (!name && !text && !photos.length && !links.length) throw new Error('Expected memory content');
      return { name, role, text, photos, links, alt: collectionText(entry.photoAlt) || 'Воспоминание сотрудника ГЕРОФАРМ' };
    }),
  };
}

function markViewed() {
  if (props.assignment?.status !== 'completed' && !props.saving) {
    emit('save', { response: { opened: true }, complete: true });
  }
}
</script>

<template>
  <DecemberTaskLayout v-bind="props" title="Этот год запомнится нам"
    @back="emit('back')" @retry="emit('retry')">
    <div class="december-copy">
            <p>В этом году в ГЕРОФАРМ было много событий, но для каждого он запомнился чем-то своим: новым проектом, личной победой, поддержкой коллег или участием в корпоративном мероприятии.</p>
            <p>В начале декабря вы присылали фотографии и рассказывали, какие моменты этого года вам особенно запомнились. Спасибо за ваши истории!</p>
            <p>Сегодня они собраны в карточках. Листайте и узнавайте, что происходило в разных командах и какие события стали важными для ваших коллег.</p>
    </div>
    <DecemberCollection title="Истории коллег" filename="memories.json" empty-message="Истории коллег пока не опубликованы."
      :parse-item="parseMemory" shuffle @ready="markViewed">
      <template #default="{ item }">
        <h3 v-if="item.title" class="memory-group-title">{{ item.title }}</h3>
        <section v-for="(entry, entryIndex) in item.entries" :key="entryIndex" class="memory-entry">
          <div v-if="entry.photos.length" class="memory-photos">
            <template v-for="(photo, photoIndex) in entry.photos" :key="photoIndex">
              <img v-if="!brokenImages.has(photo)" class="memory-photo" :src="photo" :alt="entry.alt" loading="lazy"
                @error="brokenImages.add(photo)" />
              <p v-else class="memory-story" role="status">Не удалось загрузить фотографию.</p>
            </template>
          </div>
          <div class="memory-story">
            <h4 v-if="entry.name">{{ entry.name }}</h4>
            <p v-if="entry.role" class="memory-role">{{ entry.role }}</p>
            <p v-if="entry.text">{{ entry.text }}</p>
            <a v-for="(link, linkIndex) in entry.links" :key="linkIndex" class="memory-link"
              :href="link" target="_blank" rel="noopener noreferrer">Открыть фотографию{{ entry.links.length > 1 ? ' ' + (linkIndex + 1) : '' }}</a>
          </div>
        </section>

      </template>
    </DecemberCollection>
    <div class="memory-actions december-stack">
      <div v-if="saveError">
        <p class="december-error" role="alert">{{ saveError }}</p>
        <button class="december-link" type="button" :disabled="saving" @click="markViewed">Повторить сохранение прогресса</button>
      </div>

    </div>
  </DecemberTaskLayout>
</template>

<style scoped>
.memory-group-title { margin: 0; padding: 18px 18px 0; color: var(--dec-red); font: 700 18px/1.4 'Advent Inter', sans-serif; overflow-wrap: anywhere; }
.memory-entry + .memory-entry { border-top: 1px solid var(--dec-border); }
.memory-photos { display: grid; min-width: 0; gap: 8px; }
.memory-photo { display: block; width: 100%; max-height: 580px; height: auto; object-fit: contain; background: var(--dec-paper); }
.memory-story { min-width: 0; padding: 18px; color: #70492c; overflow-wrap: anywhere; }
.memory-story h4 { margin: 0 0 6px; color: var(--dec-red); font: 700 14px/20px 'Advent Inter', sans-serif; }
.memory-story p { margin: 6px 0; white-space: pre-line; }
.memory-role { font-size: 12px; }
.memory-link { display: block; margin-top: 10px; color: var(--dec-red); text-decoration: underline; }
.memory-actions { margin-top: 24px; }
</style>
