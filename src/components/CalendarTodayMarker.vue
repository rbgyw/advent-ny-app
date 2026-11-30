<script setup lang="ts">
withDefaults(defineProps<{ day: number; viewBox?: string; contour?: string }>(), {
  viewBox: '0 0 63 55',
  // The mobile window glass, in the same coordinates as its source SVG.
  contour: 'M0 54.4587V26.8404C0 19.7219 3.28556 12.8949 9.13388 7.86135C14.9822 2.8278 22.9142 0 31.185 0C39.4558 0 47.3879 2.8278 53.2362 7.86135C59.0845 12.8949 62.3701 19.7219 62.3701 26.8404V54.4587H0Z',
});
</script>

<template>
  <div class="calendar-today-marker" :data-day="day" aria-hidden="true">
    <svg class="calendar-today-outline" :viewBox="viewBox"><path :d="contour" /></svg>
    <span class="calendar-today-badge">Сегодня</span>
  </div>
</template>

<style scoped>
.calendar-today-marker { position:absolute; inset:0; pointer-events:none; }
.calendar-today-outline { position:absolute; inset:0; width:100%; height:100%; overflow:visible; fill:none; stroke:#31553b; stroke-width:2.3; }
/* Keep the label inside the arch, below the first-row garland and bow. */
.calendar-today-badge { position:absolute; top:8px; left:50%; transform:translateX(-50%); width:48px; height:12px; border-radius:7px; background:#31553b; color:#fff8e1; font:700 8px/12px 'Advent Inter',sans-serif; text-align:center; }
</style>
