<script setup lang="ts">
import DecemberTaskLayout from './DecemberTaskLayout.vue';
import DecemberCollection from './DecemberCollection.vue';
import MemoryStoryEntry from './MemoryStoryEntry.vue';
import { collectionImage, collectionRecord, collectionText } from '../utils/collection';
import type { DecemberTaskProps, DecemberTaskEvents } from '../types/december';

const props = defineProps<DecemberTaskProps>();
const emit = defineEmits<Pick<DecemberTaskEvents, 'back' | 'retry' | 'save'>>();

function parseMemory(value: unknown, source: URL) {
  const item = collectionRecord(value);
  const entries = Array.isArray(item.entries) ? item.entries.map(collectionRecord) : [item];
  if (!entries.length) throw new Error('Expected at least one memory');
  return {
    title: collectionText(item.title),
    entries: entries.map(entry => {
      const legacyPhoto = collectionImage(entry.photoUrl, source);
      const images = Array.isArray(entry.photos) ? entry.photos.map(path => collectionImage(path, source)) : [];
      if (legacyPhoto) images.unshift(legacyPhoto);
      const links = Array.isArray(entry.photoLinks) ? entry.photoLinks.map(path => collectionImage(path, source)) : [];
      const photos = Array.from({ length: Math.max(images.length, links.length) }, (_, index) => ({
        image: images[index], link: links[index],
      })).filter(photo => photo.image || photo.link);
      const name = collectionText(entry.name);
      const role = collectionText(entry.role);
      const text = collectionText(entry.text);
      if (!name && !text && !photos.length) throw new Error('Expected memory content');
      return { name, role, text, photos, alt: collectionText(entry.photoAlt) || 'Воспоминание сотрудника ГЕРОФАРМ' };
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
        <MemoryStoryEntry v-for="(entry, entryIndex) in item.entries" :key="entryIndex" v-bind="entry" />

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
.memory-group-title { margin: 0; padding: 18px 18px 0; color: var(--dec-ink); font: 500 22px/27px 'Advent Inter', sans-serif; overflow-wrap: anywhere; }
.memory-group-title + :deep(.memory-story) { padding-top: 10px; }
.memory-actions { margin-top: 24px; }
</style>
