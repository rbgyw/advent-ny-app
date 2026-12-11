<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { getActivePinia } from 'pinia';
import { RouterView } from 'vue-router';
import { navigationPending, navigationError, navigationDestination, screenPending, screenError, screenBackground, screenBackgroundLayer } from './router/status';
import { usePageMotion } from './composables/usePageMotion';
import ScreenLoader from './components/ui/ScreenLoader.vue';
import ScreenReadyBoundary from './components/ui/ScreenReadyBoundary.vue';
usePageMotion();
const pinia = getActivePinia()!;
const calendarOwner = computed(() => pinia.state.value.auth?.user?.id as string | undefined);
const cachedCalendarReady = ref(false);
watch(calendarOwner, () => { cachedCalendarReady.value = false; }, { flush: 'sync' });
const returningToCalendar = computed(() => Boolean(calendarOwner.value) && cachedCalendarReady.value &&
  /^\/calendar\/?(?:[?#]|$)/.test(navigationDestination.value));
const task = computed(() => /^\/task\//.test(navigationDestination.value || location.pathname));
const splash = computed(() => /^\/(?:[?#]|$)/.test(navigationDestination.value || location.pathname));
const theme = computed(() => {
  const path = navigationDestination.value || location.pathname;
  if (path.startsWith('/calendar')) return 'calendar';
  if (splash.value || path.startsWith('/rules')) return 'night';
  const day = Number(path.match(/^\/task\/(\d+)/)?.[1]);
  const assignment = pinia.state.value.calendar?.tasks?.find((item: { position: number }) => item.position === day);
  const number = Number(assignment?.task?.slug?.match(/^task-(\d+)$/)?.[1] ?? assignment?.task_id ?? day);
  return task.value && [4, 6, 7, 11, 14, 17, 19, 21, 25].includes(number) ? 'night' : 'warm';
});
function retry() { window.location.reload(); }
</script>

<template>
  <ScreenLoader v-if="navigationError || screenError || (!returningToCalendar && (navigationPending || screenPending))"
    :label="splash ? 'Загружаем заставку…' : task ? 'Загружаем задание...' : 'Открываем календарь...'"
    :data-splash="splash ? '' : undefined"
    :theme="theme" :background="screenBackground" :background-layer="screenBackgroundLayer" :error="navigationError || screenError?.message" @retry="retry" />
  <RouterView v-slot="{ Component, route }">
    <KeepAlive :key="calendarOwner">
      <ScreenReadyBoundary v-if="Component && route.name === 'calendar'" :destination="route.fullPath" @ready="cachedCalendarReady = true">
        <component :is="Component" />
      </ScreenReadyBoundary>
    </KeepAlive>
    <ScreenReadyBoundary v-if="Component && route.name !== 'calendar'" :key="route.fullPath" :destination="route.fullPath" :retain-during-navigation="returningToCalendar">
      <component :is="Component" />
    </ScreenReadyBoundary>
  </RouterView>
</template>
