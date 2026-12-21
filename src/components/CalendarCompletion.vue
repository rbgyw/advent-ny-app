<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import AppDialog from './ui/AppDialog.vue';
import star from '../assets/calendar/completion/d67593025e892b86.svg';
import checkCircle from '../assets/calendar/completion/7929f2b38dc62c7c.svg';
import badgeOuter from '../assets/calendar/completion/b52313b90f8f034e.svg';
import badgeInner from '../assets/calendar/completion/c52f788d8c0278c8.svg';
import badgeStar from '../assets/calendar/completion/6967670aae369a28.svg';
import badgeCheck from '../assets/calendar/completion/669242f80459ec02.svg';

const props = defineProps<{ eligible: boolean; active: boolean; owner?: string }>();
const emit = defineEmits<{ focusCalendar: [] }>();
// Wide desktop layouts must work even with a touchscreen or DevTools touch emulation.
// Compact, taller touch layouts (e.g. 1376 × 1032 iPad) keep the badge.
const persistentMedia = window.matchMedia('(min-width: 1440px), (min-width: 1024px) and (min-aspect-ratio: 5/3), (min-width: 1024px) and (hover: hover) and (pointer: fine)');
const persistent = ref(persistentMedia.matches);
const container = ref<InstanceType<typeof AppDialog> | HTMLElement>();
function getDialog() {
  const value = container.value;
  return value instanceof HTMLElement ? undefined : value;
}
function updateDisplay() { persistent.value = persistentMedia.matches; }
onMounted(() => persistentMedia.addEventListener('change', updateDisplay));
let announcedOwner: string | undefined;
let opened = false;

function close() {
  opened = false;
  getDialog()?.close();
}
async function show() {
  await nextTick();
  const dialog = getDialog();
  if (persistent.value || !props.eligible || !props.active || !props.owner || !dialog?.isConnected) return;
  dialog.showModal();
  opened = true;
  announcedOwner = props.owner;
}
watch(() => [props.eligible, props.active, props.owner, persistent.value] as const, ([eligible, active, owner, isPersistent], previous) => {
  if (previous && owner !== previous[2]) {
    announcedOwner = undefined;
    close();
  }
  if (!eligible || !active) {
    // Close immediately on an invalid/loading calendar, without treating it as a new achievement.
    close();
    return;
  }
  if (isPersistent) {
    close();
    announcedOwner = owner;
    return;
  }
  if (announcedOwner !== owner && !opened) void show();
}, { immediate: true, flush: 'post' });
onBeforeUnmount(() => {
  persistentMedia.removeEventListener('change', updateDisplay);
  close();
});
</script>

<template>
  <button v-if="eligible && active && !persistent" class="calendar-mandatory-complete" type="button"
    aria-label="7 из 7 обязательных заданий выполнены" aria-haspopup="dialog" @click="show">
    <img class="completion-badge-outer" :src="badgeOuter" alt="" />
    <img class="completion-badge-inner" :src="badgeInner" alt="" />
    <img class="completion-badge-star" :src="badgeStar" alt="" />
    <span class="completion-badge-check"><img :src="badgeCheck" alt="" /><span aria-hidden="true">✓</span></span>
  </button>
  <component v-if="eligible && active" :is="persistent ? 'aside' : AppDialog" ref="container"
    :class="persistent ? 'calendar-completion-panel' : 'calendar-completion-dialog'"
    aria-labelledby="calendar-completion-title" @close="opened = false">
    <button v-if="!persistent" type="button" class="calendar-completion-close" aria-label="Закрыть" @click="close">×</button>
    <div class="calendar-completion-icon" aria-hidden="true">
      <img :src="star" alt="" />
      <span><img :src="checkCircle" alt="" /><span>✓</span></span>
    </div>
    <p class="calendar-completion-eyebrow">7 ИЗ 7 · ОБЯЗАТЕЛЬНЫЕ ЗАДАНИЯ</p>
    <h2 id="calendar-completion-title">Все обязательные задания выполнены!</h2>
    <p>Всем победителям придёт письмо на почту <strong>25 декабря после 17:00</strong> — в нём будет информация, как получить подарок.</p>
    <p>А пока не останавливайтесь: открывайте оставшиеся окна адвента!</p>
    <button type="button" class="calendar-completion-action" @click="persistent ? emit('focusCalendar') : close()">К календарю</button>
  </component>
</template>

<style scoped>
.calendar-mandatory-complete { position: absolute; z-index: 4; bottom: calc(var(--facade-height) + 8px); right: max(12px, calc((100% - var(--stage-width)) / 2 + 24px)); width: 67px; height: 67px; border: 0; padding: 0; background: none; cursor: pointer; border-radius: 50%; }
.calendar-mandatory-complete > img { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); }
.completion-badge-check { position: absolute; top: 0; right: 0; display: grid; place-items: center; }
.completion-badge-check span, .calendar-completion-icon > span > span { position: absolute; color: white; font: 400 11px/1 'Advent Inter', sans-serif; }
.calendar-completion-dialog, .calendar-completion-panel { box-sizing: border-box; position: fixed; inset: 0; margin: auto; width: min(355px, calc(100% - 24px)); max-height: calc(100dvh - 24px); min-height: min(406px, calc(100dvh - 24px)); overflow-y: auto; padding: 34px 30px 36px; border: 0; border-radius: 25px; background: url('../assets/calendar/completion/b8425f8039718006.svg') center / calc(100% - 25px) calc(100% - 25px) no-repeat, url('../assets/calendar/completion/f39d80bcb5ffa025.svg') center / calc(100% - 8px) calc(100% - 8px) no-repeat, url('../assets/calendar/completion/09504fdb2297be98.svg') center / 100% 100% no-repeat, #fff5e3; color: #70492c; font: 400 14px/17px 'Advent Inter', sans-serif; text-align: left; }
.calendar-completion-dialog:not([open]) { display: none; }
.calendar-completion-dialog::backdrop { background: #210f0eb8; }
.calendar-completion-close { position: absolute; top: 22px; right: 22px; width: 38px; height: 38px; border: 0; background: transparent; color: #a7280b; font: 400 28px/1 'Advent Inter', sans-serif; cursor: pointer; }
.calendar-completion-icon { position: relative; width: 52px; height: 52px; }
.calendar-completion-icon > span { position: absolute; bottom: 0; right: 0; display: grid; place-items: center; }
.calendar-completion-eyebrow { margin: 14px 0 12px; color: #a7280b; font: 700 10px/13px 'Advent Inter', sans-serif; }
:is(.calendar-completion-dialog, .calendar-completion-panel) h2 { margin: 0 0 18px; color: #623c28; font: 600 26px/31px 'Advent STIX', serif; overflow-wrap: anywhere; }
:is(.calendar-completion-dialog, .calendar-completion-panel) p:not(.calendar-completion-eyebrow) { margin: 0 0 12px; }
.calendar-completion-action { display: block; width: 100%; min-height: 52px; margin-top: 30px; border: 0; border-radius: 13px; background: #a7280b url('../assets/calendar/completion/f7395a520aa0af4f.svg') center / 100% 100% no-repeat; color: #ffe6bc; font: 700 14px/20px 'Advent Inter', sans-serif; cursor: pointer; }
.calendar-completion-close:focus-visible, .calendar-completion-action:focus-visible, .calendar-mandatory-complete:focus-visible { outline: 3px solid #2c624c; outline-offset: 3px; }
/* The wide facade is bottom-aligned; anchor the tablet badge to its roof, not the viewport. */
@media (min-width: 640px) {
  .calendar-mandatory-complete {
    bottom: calc(var(--facade-height) - 74px);
    left: min(calc(50% + var(--stage-width) * .19 + 40px), calc(100% - 79px));
    right: auto;
  }
}
/* A persistent, non-modal desktop card leaves all calendar windows interactive. */
.calendar-completion-panel {
  position: absolute;
  z-index: 4;
  inset: auto auto max(24px, calc(var(--stage-width) * 34 / 1440)) calc(50% + var(--stage-width) * 291 / 1440);
  margin: 0;
  width: min(370px, calc(50% - var(--stage-width) * 291 / 1440 - 20px));
  min-height: 0;
  max-height: none;
  padding: 34px clamp(22px, 2.1vw, 30px) 25px;
  overflow: visible;
  background: url('../assets/calendar/completion/dbd63a1cbbeaabf1.svg') center / calc(100% - 25px) calc(100% - 25px) no-repeat,
    url('../assets/calendar/completion/d05e8a063a2a4db7.svg') center / calc(100% - 8px) calc(100% - 8px) no-repeat,
    url('../assets/calendar/completion/457bf657da31668e.svg') center / 100% 100% no-repeat, #fff5e3;
}
.calendar-completion-panel .calendar-completion-action { margin-top: 24px; }
.calendar-completion-panel h2 { font-size: clamp(20px, 1.81vw, 26px); line-height: 1.19; }
@media (max-width: 360px) { .calendar-completion-dialog { padding-inline: 24px; } }
</style>
