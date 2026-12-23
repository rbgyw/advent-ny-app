<script setup lang="ts">
import { ref } from 'vue';
import DecemberTaskLayout from './DecemberTaskLayout.vue';
import DecemberCollection from './DecemberCollection.vue';
import television from '../assets/dec-24/christmas-movies.png';
import { collectionLocalImage, collectionRecord, collectionText } from '../utils/collection';
import type { DecemberTaskProps, DecemberTaskEvents } from '../types/december';

const props = defineProps<DecemberTaskProps>();
const emit = defineEmits<Pick<DecemberTaskEvents, 'back' | 'retry' | 'save'>>();
const brokenImages = ref(new Set<string>());

function parseMovie(value: unknown, source: URL) {
  const item = collectionRecord(value);
  const title = collectionText(item.title);
  const year = item.year;
  if (!title) throw new Error('Expected a film title');

  const authors = collectionText(item.author).split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const separator = line.indexOf(', ');
    return separator === -1
      ? { name: line, role: '' }
      : { name: line.slice(0, separator), role: line.slice(separator + 2).trim() };
  });
  return {
    title,
    year: typeof year === 'number' && Number.isInteger(year) && year >= 1000 && year <= 9999 ? year : undefined,
    comment: collectionText(item.comment),
    authors,
    image: collectionLocalImage(item.imageUrl, source),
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
    <DecemberCollection class="movie-collection" title="Фильмы от коллег" filename="movies.json" empty-message="Киноподборка пока не опубликована."
      :parse-item="parseMovie" @ready="markViewed">
      <template #default="{ item }">
        <div class="movie-details">
          <img v-if="item.image && !brokenImages.has(item.image)" class="movie-image" :src="item.image" :alt="item.alt" loading="lazy" decoding="async"
            @error="brokenImages.add(item.image)" />
          <p v-else-if="item.image" class="movie-image-status" role="status">Не удалось загрузить постер.</p>
          <h3>{{ item.title }}</h3>
          <p v-if="item.year" class="movie-year">{{ item.year }} год</p>
          <div v-if="item.authors.length" class="movie-authors">
            <p v-for="(author, index) in item.authors" :key="index" class="movie-author">
              <strong>{{ author.name }}</strong>
              <span v-if="author.role">{{ author.role }}</span>
            </p>
          </div>
          <p v-if="item.comment" class="movie-comment">{{ item.comment }}</p>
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
.movie-collection {
  max-width: 360px;
  margin-inline: auto;
  container-type: inline-size;
}
.movie-details {
  min-width: 0;
  padding: 8.5% 9% 9%;
  color: var(--dec-ink);
  overflow-wrap: anywhere;
}
.movie-image {
  display: block;
  width: 82%;
  aspect-ratio: 3 / 4;
  margin: 0 auto clamp(16px, 8cqi, 28px);
  border-radius: clamp(9px, 4cqi, 15px);
  background: var(--dec-paper);
  object-fit: fill;
}
.movie-image-status { margin: 0 0 16px; }
.movie-details h3 {
  margin: 0;
  color: var(--dec-red);
  font: 700 clamp(23px, 8.3cqi, 30px)/1.08 'Advent Inter', sans-serif;
}
.movie-year { margin: 6px 0 0; font-size: 12px; }
.movie-authors { display: grid; gap: 4px; margin-top: 8px; }
.movie-author { margin: 0; font-size: 12px; line-height: 1.35; }
.movie-author span { display: block; color: var(--dec-body); }
.movie-comment {
  margin: clamp(16px, 6cqi, 22px) 0 0;
  color: var(--dec-body);
  font-size: clamp(14px, 4.2cqi, 15px);
  line-height: 1.5;
  white-space: pre-line;
}
.movie-actions { margin-top: 24px; }

@media (min-width: 768px) {
  .movie-collection { max-width: none; }
  .movie-details { padding: 30px 32px 32px; }
  .movie-image { max-width: 240px; }
}
</style>
