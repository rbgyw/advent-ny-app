<script setup lang="ts">
import { computed } from 'vue'
import type { AdminFilters } from '../../types/admin'
import { sportLevels } from '../../content/sport-task'
import { reviewNames } from '../../services/admin/presentation'
const props = defineProps<{ sport: boolean }>()
const filters = defineModel<AdminFilters>({ required: true })
const statuses = computed(() => Object.entries(reviewNames).filter(([key]) =>
  props.sport ? key !== 'photo_pending' : ['received', 'completed', 'photo_pending'].includes(key)))
</script>

<template>
  <div class="manager-filters">
    <label>ФИО<input v-model.trim="filters.p_name" type="search" maxlength="250" placeholder="Имя или фамилия"></label>
    <label>Email<input v-model.trim="filters.p_email" type="search" maxlength="250" placeholder="Email участника"></label>
    <label>Отправлено с<input v-model="filters.p_from" type="date" min="2000-01-01" max="2100-01-01"></label>
    <label>Отправлено по<input v-model="filters.p_to" type="date" min="2000-01-01" max="2100-01-01"></label>
    <label>Выполнение
      <select v-model="filters.p_status"><option :value="null">Любой статус</option>
        <option value="completed">Выполнено</option><option value="incomplete">Не завершено</option></select>
    </label>
    <label>Вложения
      <select v-model="filters.p_attachments"><option :value="null">Все материалы</option>
        <option :value="true">Есть вложения</option><option :value="false">Без вложений</option></select>
    </label>
    <label>Для публикации
      <select v-model="filters.p_selected"><option :value="null">Все материалы</option>
        <option :value="true">Отобрано</option><option :value="false">Без отметки</option></select>
    </label>
    <label v-if="sport">Уровень
      <select v-model="filters.p_level"><option :value="null">Все уровни</option>
        <option v-for="(level, key) in sportLevels" :key="key" :value="key">{{ level.title }}</option></select>
    </label>
    <label>Проверка
      <select v-model="filters.p_review"><option :value="null">Все статусы</option>
        <option v-for="([key, label]) in statuses" :key="key" :value="key">{{ label }}</option></select>
    </label>
  </div>
</template>
