<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import type { AdminAttachment } from '../../types/admin'

const props = defineProps<{ file: AdminAttachment; url?: string; unavailable?: boolean }>()
const emit = defineEmits<{ visible: [id: string]; open: [file: AdminAttachment] }>()
const anchor = ref<HTMLElement>()
const failed = ref(false)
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
    <img v-if="url && !failed" :src="url" loading="lazy" referrerpolicy="no-referrer" alt="" @error="failed = true">
    <span v-else>{{ unavailable || failed ? 'Открыть фото' : 'Фото' }}</span>
  </button>
</template>
