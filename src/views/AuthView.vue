<template>
  <VerificationCodeForm
    v-if="pending?.screen === 'code'"
    :loading="authStore.operation === 'verify'"
    :resending="authStore.operation === 'resend'"
    :error="authStore.error"
    :invalid-code="invalidCode"
    :resend-succeeded="resendSucceeded"
    :remaining="remaining"
    :verify-remaining="verifyRemaining"
    :sent="pending.result === 'sent'"
    :back-label="mode === 'register' ? 'Вернуться к регистрации' : 'Вернуться ко входу'"
    @submit="handleVerification"
    @resend="handleResend"
    @back="editEmail"
    @edit="clearVerificationError"
  />
  <RegistrationForm
    v-else-if="mode === 'register'"
    v-model:draft="authStore.registrationDraft"
    :loading="busy"
    :error="authStore.error"
    :can-enter-code="Boolean(pending)"
    :remaining="remaining"
    @submit="handleRegistration"
    @code="authStore.openOtp()"
    @login="switchMode('login')"
  />
  <PageLayout background-variant="warm" v-else class="auth-page">
    <div class="auth-layout">
      <AppHeader class="auth-header">
        <RouterLink to="/rules" class="auth-back" aria-label="Вернуться к правилам"><span aria-hidden="true"></span></RouterLink>
        <p>ГЕРОФАРМ</p>
      </AppHeader>
      <section class="auth-card" aria-labelledby="login-title">
        <h1 id="login-title">Вход</h1>
        <p class="auth-intro">Укажите корпоративную почту — мы отправим код для входа.</p>
        <form @submit.prevent="handleLogin" :aria-busy="busy">
          <fieldset :disabled="busy">
            <FormField class="email-field" for-id="login-email" label="Корпоративная почта">
              <input id="login-email" v-model="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="ivan.ivanov@geropharm.com" required />
            </FormField>
            <p v-if="authStore.error" class="auth-error" role="alert">{{ authStore.error }}</p>
            <AppButton v-if="authStore.sessionUnavailable" class="auth-enter-code" type="button"
              :disabled="busy || authStore.restoring" @click="authStore.initialize()">
              {{ authStore.restoring ? 'Проверяем сеанс…' : 'Попробовать восстановить сеанс' }}
            </AppButton>
            <AppButton :loading="busy" class="auth-submit" type="submit" :disabled="remaining > 0">{{ busy ? 'Подождите...' : remaining ? `Отправить повторно через ${remaining} с` : 'Войти' }}</AppButton>
            <AppButton v-if="pending" class="auth-enter-code" type="button" @click="authStore.openOtp()">Уже получили код? Ввести код</AppButton>
          </fieldset>
        </form>
        <nav v-if="!busy" class="auth-alternatives" aria-label="Резервный вход">
          Не получается войти по коду?
          <RouterLink :to="{ name: 'auth-password-request', query: { redirect: route.query.redirect } }">Получить пароль для входа</RouterLink>
          <RouterLink :to="{ name: 'auth-password', query: { redirect: route.query.redirect } }">Уже есть пароль? Войти по паролю</RouterLink>
        </nav>
      </section>
      <AppButton class="auth-login" type="button" :disabled="busy" @click="switchMode('register')">Нет аккаунта? Зарегистрироваться</AppButton>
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
import RegistrationForm from '../components/RegistrationForm.vue';
import VerificationCodeForm from '../components/VerificationCodeForm.vue';
import { useAuthStore } from '../stores/auth';
import type { RegistrationFormData } from '../types/registration';
import type { AuthMode } from '../utils/auth-errors';

const route = useRoute();
const router = useRouter();
const authStore = useAuthStore();
const queryMode = route.query.mode;
const mode = ref<AuthMode>(queryMode === 'login' || queryMode === 'register' ? queryMode : authStore.otp.pending?.mode ?? 'login');
if (authStore.otp.pending && authStore.otp.pending.mode !== mode.value) authStore.clearOtp();

const pending = computed(() => authStore.otp.pending?.mode === mode.value ? authStore.otp.pending : null);
const email = computed({
  get: () => authStore.emailDraft,
  set: value => { authStore.emailDraft = value; },
});
if (pending.value && email.value && pending.value.email !== email.value.trim().toLowerCase()) {
  authStore.clearOtp();
}
const invalidCode = ref(false);
const resendSucceeded = ref(0);
const busy = computed(() => !!authStore.operation);
const formEmail = computed(() => mode.value === 'register' ? authStore.registrationDraft.email : email.value);
const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
onUnmounted(() => clearInterval(timer));
const secondsUntil = (deadline: number) => Math.max(0, Math.ceil((deadline - Math.max(now.value, Date.now())) / 1000));
const remaining = computed(() => secondsUntil(authStore.otpCooldownUntil(pending.value?.email ?? formEmail.value)));
const verifyRemaining = computed(() => secondsUntil(authStore.otp.verifyLimitUntil));

watch(formEmail, (next, previous) => {
  const address = next.trim().toLowerCase();
  if (address === previous.trim().toLowerCase() || pending.value?.screen === 'code') return;
  if (pending.value && pending.value.email !== address) authStore.clearOtp();
  else authStore.clearOtpError();
});
watch(() => authStore.isAuthenticated, authenticated => {
  if (authenticated && authStore.operation !== 'verify') void goToDestination();
});

function clearVerificationError() {
  if (busy.value) return;
  authStore.clearOtpError();
  invalidCode.value = false;
}

function editEmail() {
  const address = pending.value?.email;
  if (!address || busy.value) return;
  if (mode.value === 'register') authStore.registrationDraft.email = address;
  else email.value = address;
  authStore.editOtpEmail();
  invalidCode.value = false;
  resendSucceeded.value = 0;
}

function switchMode(newMode: AuthMode) {
  if (busy.value) return;
  if (newMode === 'register' && !authStore.registrationDraft.email) authStore.registrationDraft.email = email.value;
  authStore.clearOtp();
  invalidCode.value = false;
  void router.replace({ query: { ...route.query, mode: newMode } });
}

async function goToDestination() {
  const redirect = route.query.redirect;
  const destination = typeof redirect === 'string' && redirect.startsWith('/') &&
    !redirect.startsWith('//') && !redirect.startsWith('/\\') ? redirect : '/calendar';
  await router.replace(destination);
}

async function handleVerification(code: string) {
  const address = pending.value?.email;
  if (!address || busy.value) return;
  const result = await authStore.verifyEmailCode(address, code);
  invalidCode.value = result.invalidCode;
  if (result.success && route.name === 'auth') await goToDestination();
}

async function handleResend() {
  const address = pending.value?.email;
  if (!address || busy.value) return;
  invalidCode.value = false;
  if (await authStore.resendEmailCode(address)) resendSucceeded.value++;
}

function handleLogin() {
  return authStore.requestEmailCode('login', email.value);
}

function handleRegistration(data: RegistrationFormData) {
  return authStore.requestEmailCode('register', data.email, {
    fullName: data.fullName, workplace: data.workplace, consent: data.consent,
  });
}
</script>

<style scoped src="../assets/auth-form.css"></style>
