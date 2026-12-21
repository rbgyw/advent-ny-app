<script setup lang="ts">
import { ref } from 'vue';
import DecemberTaskLayout from './DecemberTaskLayout.vue';
import DecemberCollection from './DecemberCollection.vue';
import television from '../assets/dec-24/christmas-movies.png';
import { collectionImage, collectionRecord, collectionText } from '../utils/collection';
import type { DecemberTaskProps, DecemberTaskEvents } from '../types/december';

const props = defineProps<DecemberTaskProps>();
const emit = defineEmits<Pick<DecemberTaskEvents, 'back' | 'retry' | 'save'>>();
const brokenImages = ref(new Set<string>());

function parseMovie(value: unknown, source: URL) {
  const item = collectionRecord(value);
  const title = collectionText(item.title);
  const year = item.year;
  if (!title) throw new Error('Expected a film title');
  return {
    title,
    year: typeof year === 'number' && Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined,
    comment: collectionText(item.comment),
    author: collectionText(item.author),
    image: collectionImage(item.imageUrl, source),
    source: collectionImage(item.sourceUrl, source),
    alt: collectionText(item.imageAlt) || title,
  };
}

function markViewed() {
  if (props.assignment?.status !== 'completed' && !props.saving) {
    emit('save', { response: { opened: true }, complete: true });
  }
}

</script>

<template>
  <DecemberTaskLayout v-bind="props" title="Киноподборка от сотрудников ГЕРОФАРМ"
    @back="emit('back')" @retry="emit('retry')">
    <img class="movie-television" :src="television" width="550" height="460" alt="Ретро-телевизор с надписью Christmas Movies" />
    <div class="december-copy">
            <p>До Нового года осталась ровно неделя. Между завершением рабочих задач, покупкой подарков и составлением меню пора выбрать и кино для праздничных вечеров.</p>
            <p>В декабре вы присылали фильмы, которые советуете посмотреть каждому. Из ваших рекомендаций получилась подборка любимого новогоднего кино сотрудников ГЕРОФАРМ — с комментариями о том, почему эти фильмы стоит увидеть.</p>
            <p>Листайте карточки, выбирайте фильм по душе и сохраняйте подборку на праздники!</p>
    </div>
    <DecemberCollection title="Фильмы от коллег" filename="movies.json" empty-message="Киноподборка пока не опубликована."
      :parse-item="parseMovie" @ready="markViewed">
      <template #default="{ item }">
        <div class="movie-details">
          <h3>{{ item.title }}</h3>
          <p v-if="item.year" class="movie-year">{{ item.year }} год</p>
          <p v-if="item.author" class="movie-author">{{ item.author }}</p>
          <img v-if="item.image && !brokenImages.has(item.image)" class="movie-image" :src="item.image" :alt="item.alt" loading="lazy" decoding="async"
            @error="brokenImages.add(item.image)" />
          <p v-else-if="item.image" role="status">Не удалось загрузить постер.</p>
          <a v-if="item.source" class="movie-source" :href="item.source" target="_blank" rel="noopener noreferrer">Открыть постер</a>
          <template v-if="item.comment">
            <p class="movie-note">Совет коллеги</p>
            <p class="movie-comment">{{ item.comment }}</p>
          </template>
        </div>
      </template>
    </DecemberCollection>
    <div class="movie-actions december-stack">
      <div v-if="saveError">
        <p class="december-error" role="alert">{{ saveError }}</p>
        <button class="december-link" type="button" :disabled="saving" @click="markViewed">Повторить сохранение прогресса</button>
      </div>

    </div>
  </DecemberTaskLayout>
</template>

<style scoped>
.movie-television { display: block; width: 100%; height: auto; margin-bottom: 26px; }
.movie-image { display: block; width: auto; max-width: 100%; height: auto; max-height: 580px; margin: 18px auto 0; object-fit: contain; background: var(--dec-paper); border-radius: 12px; }
.movie-details { min-width: 0; padding: 18px; color: #70492c; overflow-wrap: anywhere; }
.movie-author { margin: 8px 0; color: var(--dec-red); font-size: 14px; font-weight: 700; white-space: pre-line; }
.movie-source { display: inline-block; margin-top: 8px; color: var(--dec-red); text-decoration: underline; }
.movie-details h3 { margin: 0 0 6px; color: var(--dec-ink); font: 500 22px/27px 'Advent Inter', sans-serif; }
.movie-year { font-size: 12px; }
.movie-note { margin-top: 14px; color: var(--dec-red); font-size: 12px; font-weight: 700; }
.movie-comment { margin-top: 4px; white-space: pre-line; }
.movie-actions { margin-top: 24px; }
</style>
