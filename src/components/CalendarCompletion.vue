<script setup lang="ts">
import { nextTick, onBeforeUnmount, ref, watch } from 'vue';
import AppDialog from './ui/AppDialog.vue';
import star from '../assets/calendar/completion/d67593025e892b86.svg';
import checkCircle from '../assets/calendar/completion/7929f2b38dc62c7c.svg';
import badgeOuter from '../assets/calendar/completion/b52313b90f8f034e.svg';
import badgeInner from '../assets/calendar/completion/c52f788d8c0278c8.svg';
import badgeStar from '../assets/calendar/completion/6967670aae369a28.svg';
import badgeCheck from '../assets/calendar/completion/669242f80459ec02.svg';

const props = defineProps<{ eligible: boolean; active: boolean; owner?: string }>();
const dialog = ref<InstanceType<typeof AppDialog>>();
let announcedOwner: string | undefined;
let opened = false;

function close() {
  opened = false;
  dialog.value?.close();
}
async function show() {
  await nextTick();
  if (!props.eligible || !props.active || !props.owner || !dialog.value?.isConnected) return;
  dialog.value.showModal();
  opened = true;
  announcedOwner = props.owner;
}
watch(() => [props.eligible, props.active, props.owner] as const, ([eligible, active, owner], previous) => {
  if (previous && owner !== previous[2]) {
    announcedOwner = undefined;
    close();
  }
  if (!eligible || !active) {
    // Close immediately on an invalid/loading calendar, without treating it as a new achievement.
    close();
    return;
  }
  if (announcedOwner !== owner && !opened) void show();
}, { immediate: true, flush: 'post' });
onBeforeUnmount(close);
</script>

<template>
  <button v-if="eligible && active" class="calendar-mandatory-complete" type="button"
    aria-label="7 из 7 обязательных заданий выполнены" aria-haspopup="dialog" @click="show">
    <img class="completion-badge-outer" :src="badgeOuter" alt="" />
    <img class="completion-badge-inner" :src="badgeInner" alt="" />
    <img class="completion-badge-star" :src="badgeStar" alt="" />
    <span class="completion-badge-check"><img :src="badgeCheck" alt="" /><span aria-hidden="true">✓</span></span>
  </button>
  <AppDialog v-if="eligible && active" ref="dialog" class="calendar-completion-dialog"
    aria-labelledby="calendar-completion-title" @close="opened = false">
    <button type="button" class="calendar-completion-close" aria-label="Закрыть" @click="close">×</button>
    <div class="calendar-completion-icon" aria-hidden="true">
      <img :src="star" alt="" />
      <span><img :src="checkCircle" alt="" /><span>✓</span></span>
    </div>
    <p class="calendar-completion-eyebrow">7 ИЗ 7 · ОБЯЗАТЕЛЬНЫЕ ЗАДАНИЯ</p>
    <h2 id="calendar-completion-title">Все обязательные задания выполнены!</h2>
    <p>Проверяйте информацию об итогах 25 декабря после 17:00.</p>
    <p>А пока можно выполнить оставшиеся необязательные задания.</p>
    <button type="button" class="calendar-completion-action" @click="close">К календарю</button>
  </AppDialog>
</template>

<style scoped>
.calendar-mandatory-complete { position: absolute; z-index: 4; top: 77px; right: max(6px, calc((100% - var(--stage-width)) / 2 + 6px)); width: 67px; height: 67px; border: 0; padding: 0; background: none; cursor: pointer; border-radius: 50%; }
.calendar-mandatory-complete > img { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); }
.completion-badge-check { position: absolute; top: 0; right: 0; display: grid; place-items: center; }
.completion-badge-check span, .calendar-completion-icon > span > span { position: absolute; color: white; font: 400 11px/1 'Advent Inter', sans-serif; }
.calendar-completion-dialog { box-sizing: border-box; position: fixed; inset: 0; margin: auto; width: min(355px, calc(100% - 24px)); max-height: calc(100dvh - 24px); min-height: min(406px, calc(100dvh - 24px)); overflow-y: auto; padding: 34px 30px 36px; border: 0; border-radius: 25px; background: url('../assets/calendar/completion/b8425f8039718006.svg') center / calc(100% - 25px) calc(100% - 25px) no-repeat, url('../assets/calendar/completion/f39d80bcb5ffa025.svg') center / calc(100% - 8px) calc(100% - 8px) no-repeat, url('../assets/calendar/completion/09504fdb2297be98.svg') center / 100% 100% no-repeat, #fff5e3; color: #70492c; font: 400 14px/17px 'Advent Inter', sans-serif; text-align: left; }
.calendar-completion-dialog:not([open]) { display: none; }
.calendar-completion-dialog::backdrop { background: #210f0eb8; }
.calendar-completion-close { position: absolute; top: 22px; right: 22px; width: 38px; height: 38px; border: 0; background: transparent; color: #a7280b; font: 400 28px/1 'Advent Inter', sans-serif; cursor: pointer; }
.calendar-completion-icon { position: relative; width: 52px; height: 52px; }
.calendar-completion-icon > span { position: absolute; bottom: 0; right: 0; display: grid; place-items: center; }
.calendar-completion-eyebrow { margin: 14px 0 12px; color: #a7280b; font: 700 10px/13px 'Advent Inter', sans-serif; }
.calendar-completion-dialog h2 { margin: 0 0 18px; color: #623c28; font: 600 26px/31px 'Advent STIX', serif; overflow-wrap: anywhere; }
.calendar-completion-dialog p:not(.calendar-completion-eyebrow) { margin: 0 0 12px; }
.calendar-completion-action { display: block; width: 100%; min-height: 52px; margin-top: 30px; border: 0; border-radius: 13px; background: #a7280b url('../assets/calendar/completion/f7395a520aa0af4f.svg') center / 100% 100% no-repeat; color: #ffe6bc; font: 700 14px/20px 'Advent Inter', sans-serif; cursor: pointer; }
.calendar-completion-close:focus-visible, .calendar-completion-action:focus-visible, .calendar-mandatory-complete:focus-visible { outline: 3px solid #2c624c; outline-offset: 3px; }
@media (min-width: 1024px) { .calendar-mandatory-complete { top: auto; bottom: clamp(75px, 18vh, 185px); right: clamp(32px, 10vw, 175px); } }
@media (max-width: 360px) { .calendar-completion-dialog { padding-inline: 24px; } }
</style>
