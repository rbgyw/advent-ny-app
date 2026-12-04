<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AdminAttachment } from '../../types/admin'

const props = defineProps<{ file: AdminAttachment; url?: string; unavailable?: boolean }>()
const emit = defineEmits<{ visible: [id: string]; open: [file: AdminAttachment]; fallback: [id: string] }>()
const anchor = ref<HTMLElement>()
let observer: IntersectionObserver | undefined
onMounted(() => {
  if (!anchor.value) return
  observer = new IntersectionObserver(([entry]) => {
    if (entry?.isIntersecting) {
      observer?.disconnect()
      emit('visible', props.file.id)
    }
  })
  observer.observe(anchor.value)
})
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <button ref="anchor" type="button" class="manager-thumbnail" :aria-label="`Открыть фото ${file.name}`" @click="emit('open', file)">
    <span class="manager-thumbnail-image">
      <img v-if="url" :src="url" loading="lazy" referrerpolicy="no-referrer" alt="" @error="emit('fallback', file.id)">
      <span v-else>{{ unavailable ? 'Превью недоступно' : 'Загружаем фото…' }}</span>
    </span>
    <span class="manager-thumbnail-name">{{ file.name }}</span>
  </button>
</template>
