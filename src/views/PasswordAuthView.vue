<template>
  <PageLayout background-variant="warm" class="auth-page">
    <div class="auth-layout">
      <AppHeader class="auth-header">
        <RouterLink v-if="!busy" :to="otpRoute" class="auth-back" aria-label="Вернуться ко входу по коду"><span aria-hidden="true"></span></RouterLink>
        <p>ГЕРОФАРМ</p>
      </AppHeader>
      <section class="auth-card" aria-labelledby="password-title">
        <h1 id="password-title">Вход по паролю</h1>
        <p class="auth-intro">Укажите корпоративную почту и пароль для входа.</p>
        <form @submit.prevent="handleLogin" :aria-busy="busy">
          <fieldset :disabled="busy">
            <FormField class="email-field" for-id="password-email" label="Корпоративная почта">
              <input id="password-email" v-model="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ivan.ivanov@geropharm.com" required @input="clearError" />
            </FormField>
            <FormField class="password-field" for-id="login-password" label="Пароль">
              <input id="login-password" v-model="password" :type="showPassword ? 'text' : 'password'" autocomplete="current-password" autocapitalize="none" spellcheck="false" required @input="clearError" />
              <button type="button" class="password-toggle" aria-controls="login-password" :aria-pressed="showPassword" @click="showPassword = !showPassword">{{ showPassword ? 'Скрыть пароль' : 'Показать пароль' }}</button>
            </FormField>
            <p v-if="authStore.passwordError" class="auth-error" role="alert">{{ authStore.passwordError }}</p>
            <AppButton :loading="busy" class="auth-submit" type="submit" :disabled="remaining > 0">{{ busy ? 'Подождите...' : remaining ? `Повторить через ${remaining} с` : 'Войти' }}</AppButton>
          </fieldset>
        </form>
        <RouterLink v-if="!busy" :to="otpRoute" class="auth-enter-code">Войти по коду из письма</RouterLink>
      </section>
    </div>
  </PageLayout>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { RouterLink, useRoute, useRouter } from 'vue-router';
import FormField from '../components/ui/FormField.vue';
import AppButton from '../components/ui/AppButton.vue';
import PageLayout from '../components/ui/PageLayout.vue';
import AppHeader from '../components/ui/AppHeader.vue';
import { useAuthStore } from '../stores/auth';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const email = ref(authStore.otp.pending?.email ?? '');
const password = ref('');
const showPassword = ref(false);
const busy = computed(() => Boolean(authStore.operation));
const otpRoute = computed(() => ({ name: 'auth', query: { redirect: route.query.redirect } }));
const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
const remaining = computed(() => Math.max(0, Math.ceil((authStore.passwordLimitUntil - now.value) / 1000)));
if (!authStore.operation) authStore.passwordError = null;
onUnmounted(() => {
  clearInterval(timer);
  password.value = '';
});

function clearError() {
  if (!busy.value && !remaining.value) authStore.passwordError = null;
}

async function goToDestination() {
  if (route.name !== 'auth-password') return;
  const redirect = route.query.redirect;
  const destination = typeof redirect === 'string' && redirect.startsWith('/') &&
    !redirect.startsWith('//') && !redirect.startsWith('/\\') ? redirect : '/calendar';
  await router.replace(destination);
}

watch(() => authStore.isAuthenticated, authenticated => {
  if (authenticated && authStore.operation !== 'password') void goToDestination();
});

async function handleLogin() {
  if (busy.value || remaining.value || authStore.isAuthenticated) return;
  const success = await authStore.loginWithPassword(email.value, password.value);
  password.value = '';
  showPassword.value = false;
  if (success || authStore.isAuthenticated) await goToDestination();
}
</script>

<style scoped src="../assets/auth-form.css"></style>
<style scoped>
.password-toggle { align-self: flex-end; min-height: 44px; padding: 6px; border: 0; background: transparent; color: var(--color-action); font: inherit; text-decoration: underline; cursor: pointer; }
a.auth-enter-code { width: fit-content; box-sizing: border-box; display: grid; place-items: center; text-align: center; }
</style>
