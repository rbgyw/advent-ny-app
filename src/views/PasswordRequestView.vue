<template>
  <PageLayout background-variant="warm" class="auth-page">
    <div class="auth-layout">
      <AppHeader class="auth-header">
        <RouterLink v-if="!busy" :to="otpRoute" class="auth-back" aria-label="Вернуться ко входу по коду"><span aria-hidden="true"></span></RouterLink>
        <p>ГЕРОФАРМ</p>
      </AppHeader>
      <section class="auth-card" aria-labelledby="request-title">
        <h1 id="request-title">Получить пароль для входа</h1>
        <p class="auth-intro">Отправим ссылку для установки пароля на вашу корпоративную почту.</p>
        <form @submit.prevent="send" :aria-busy="busy">
          <fieldset :disabled="busy">
            <FormField class="email-field" for-id="recovery-email" label="Корпоративная почта">
              <input id="recovery-email" v-model="authStore.emailDraft" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ivan.ivanov@geropharm.com" required @input="clearMessage" />
            </FormField>
            <p v-if="message" :class="error ? 'auth-error' : 'auth-intro'" :role="error ? 'alert' : 'status'">{{ message }}</p>
            <AppButton class="auth-submit" type="submit" :loading="busy" :disabled="remaining > 0">
              {{ busy ? 'Подождите...' : remaining ? `Отправить повторно через ${remaining} с` : sent ? 'Отправить повторно' : 'Отправить ссылку' }}
            </AppButton>
          </fieldset>
        </form>
        <nav v-if="!busy" class="auth-alternatives">
          <RouterLink :to="otpRoute">Вернуться ко входу по коду</RouterLink>
          <RouterLink :to="{ name: 'auth-password', query: otpRoute.query }">Уже есть пароль? Войти</RouterLink>
        </nav>
      </section>
    </div>
  </PageLayout>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref } from 'vue';
import { RouterLink, useRoute } from 'vue-router';
import PageLayout from '../components/ui/PageLayout.vue';
import AppHeader from '../components/ui/AppHeader.vue';
import FormField from '../components/ui/FormField.vue';
import AppButton from '../components/ui/AppButton.vue';
import { useAuthStore } from '../stores/auth';

const authStore = useAuthStore();
const route = useRoute();
const otpRoute = computed(() => ({ name: 'auth', query: { redirect: route.query.redirect, mode: 'login' } }));
if (!authStore.emailDraft && authStore.user?.email) authStore.emailDraft = authStore.user.email;
const busy = computed(() => Boolean(authStore.operation));
const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(timer));
const remaining = computed(() => Math.max(0, Math.ceil((authStore.recoveryLimitUntil - Math.max(now.value, Date.now())) / 1000)));
const message = ref('');
const sent = ref(false);
const error = ref(false);
function clearMessage() {
  message.value = '';
  error.value = false;
  sent.value = false;
}
async function send() {
  if (busy.value || remaining.value) return;
  clearMessage();
  const result = await authStore.requestPassword();
  if (!result) return;
  error.value = Boolean(result.error);
  sent.value = !error.value;
  message.value = result.error ?? 'Если для указанной почты существует аккаунт, мы отправим ссылку для установки пароля. Проверьте входящие сообщения и папку «Спам».';
}
</script>

<style scoped src="../assets/auth-form.css"></style>
