<script setup lang="ts">
import { ref, useId } from 'vue';
import { supportEmail } from '../content/support';
import closeArt from '../assets/film/close.svg';
import PopupDialog from './PopupDialog.vue';
import AppButton from './ui/AppButton.vue';

const dialog = ref<InstanceType<typeof PopupDialog>>();
const address = ref<HTMLInputElement>();
const titleId = useId();
const status = ref('');
let copyAttempt = 0;

function showModal() {
  status.value = '';
  copyAttempt++;
  return dialog.value?.showModal();
}

function close() { dialog.value?.close(); }

async function copyAddress() {
  const attempt = ++copyAttempt;
  try {
    await navigator.clipboard.writeText(supportEmail);
    if (dialog.value?.open && attempt === copyAttempt) status.value = 'Адрес скопирован';
  } catch {
    if (!dialog.value?.open || attempt !== copyAttempt) return;
    address.value?.focus();
    address.value?.select();
    status.value = 'Скопируйте выделенный адрес вручную.';
  }
}

defineExpose({ showModal, close });
</script>

<template>
  <PopupDialog ref="dialog" class="support-dialog" :aria-labelledby="titleId">
    <AppButton class="support-close" type="button" aria-label="Закрыть окно поддержки" @click="close">
      <img :src="closeArt" alt="" />
    </AppButton>
    <h2 :id="titleId" tabindex="-1" autofocus>Поддержка</h2>
    <input ref="address" class="support-address" type="text" :value="supportEmail" readonly aria-label="Адрес поддержки" />
    <a class="task-action" :href="`mailto:${supportEmail}`">Написать письмо</a>
    <AppButton class="task-action secondary" type="button" @click="copyAddress">Скопировать адрес</AppButton>
    <p class="support-status" role="status">{{ status }}</p>
  </PopupDialog>
</template>

<style scoped>
.support-dialog {
  box-sizing: border-box;
  width: min(345px, calc(100% - 24px));
  max-height: calc(100svh - 24px);
  padding: 24px;
  border: 0;
  border-radius: var(--radius-card);
  background: var(--color-paper);
  color: var(--color-ink);
  font: 400 14px/20px var(--font-ui);
  letter-spacing: 0;
  text-align: left;
  color-scheme: light;
}
.support-dialog::backdrop { background: rgb(66 35 19 / 55%); }
.support-dialog h2 { margin: 0 32px 16px 0; color: inherit; font: 600 26px/33px var(--font-display); letter-spacing: 0; }
.support-close { position: absolute; top: 8px; right: 8px; display: grid; place-items: center; width: 44px; height: 44px; padding: 0; border: 0; border-radius: 8px; background: transparent; cursor: pointer; }
.support-address { display: block; box-sizing: border-box; width: 100%; margin: 0 0 16px; padding: 12px; border: 1px solid #dcc8a8; border-radius: var(--radius-control); background: #fffaf0; color: inherit; font: inherit; }
.support-status { margin-top: 12px; text-align: center; }
.support-status:empty { margin-top: 0; }
.support-dialog :is(a, button, input):focus-visible { outline: 2px solid var(--color-ink); outline-offset: 2px; }
</style>
