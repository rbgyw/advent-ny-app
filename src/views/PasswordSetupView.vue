<template>
  <PageLayout background-variant="warm" class="auth-page">
    <div class="auth-layout">
      <AppHeader class="auth-header"><p>ГЕРОФАРМ</p></AppHeader>
      <section class="auth-card" aria-labelledby="setup-title">
        <h1 id="setup-title">{{ stage === 'done' ? 'Ваш пароль для входа' : 'Получите пароль для входа' }}</h1>
        <template v-if="stage === 'link'">
          <p class="auth-intro">Подтвердите ссылку из письма, чтобы войти в свой аккаунт и получить пароль.</p>
          <p>Если в браузере открыт другой аккаунт, при подтверждении ссылки он будет заменён аккаунтом из письма.</p>
          <AppButton class="auth-submit" type="button" :loading="busy" :disabled="remaining > 0" @click="confirmLink">
            {{ busy ? 'Проверяем ссылку...' : remaining ? `Повторить через ${remaining} с` : 'Подтвердить ссылку' }}
          </AppButton>
        </template>
        <template v-else-if="stage === 'verified'">
          <p class="auth-intro account-address">{{ accountEmail }}</p>
          <p>Создадим случайный пароль из 8 символов для вашего аккаунта адвент-календаря. Если пароль уже был установлен, новый заменит его.</p>
          <AppButton class="auth-submit" type="button" :loading="busy" :disabled="remaining > 0" @click="createPassword">
            {{ busy ? 'Сохраняем пароль...' : remaining ? `Повторить через ${remaining} с` : error ? 'Повторить сохранение' : 'Создать пароль' }}
          </AppButton>
        </template>
        <template v-else-if="stage === 'done'">
          <p class="auth-intro">Пароль успешно создан. Сохраните его, чтобы входить в адвент-календарь без получения одноразового кода.</p>
          <p>Этот пароль предназначен только для адвент-календаря.</p>
          <p class="created-password">{{ visiblePassword }}</p>
          <AppButton class="auth-submit" type="button" @click="copyPassword">Скопировать пароль</AppButton>
          <p v-if="copyMessage" role="status">{{ copyMessage }}</p>
          <AppButton class="auth-enter-code" type="button" @click="goToCalendar">Перейти в календарь</AppButton>
        </template>
        <template v-else>
          <p class="auth-intro">Ссылка недействительна или срок её действия истёк. Запросите новую ссылку на свою почту.</p>
        </template>
        <p v-if="error" class="auth-error" role="alert">{{ error }}</p>
        <nav v-if="!busy && stage !== 'done'" class="auth-alternatives">
          <RouterLink :to="{ name: 'auth-password-request' }">Запросить новую ссылку</RouterLink>
          <RouterLink :to="{ name: 'auth', query: { mode: 'login' } }">Вернуться ко входу по коду</RouterLink>
        </nav>
      </section>
    </div>
  </PageLayout>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, RouterLink, useRouter } from 'vue-router';
import PageLayout from '../components/ui/PageLayout.vue';
import AppHeader from '../components/ui/AppHeader.vue';
import AppButton from '../components/ui/AppButton.vue';
import { takeRecoveryHash } from '../lib/recovery-link';
import { observeAuthResponse } from '../lib/auth-transport';
import { authService, RecoverySessionChangedError, type RecoveryProof } from '../services/auth.service';
import { useAuthStore } from '../stores/auth';
import { classifyAuthError } from '../utils/auth-errors';
import { startAuthDiagnostic } from '../utils/auth-diagnostics';
import { generatePassword } from '../utils/generate-password';

const router = useRouter();
const authStore = useAuthStore();
// Only proof returned by successful verifyOtp is accepted; no URL session,
// stored flags or ordinary sign-in session can grant this component permission.
let tokenHash = takeRecoveryHash();
let proof: RecoveryProof | undefined;
let candidate = '';
let saveWasUncertain = false;
let disposed = false;
const stage = ref<'link' | 'verified' | 'done' | 'invalid'>(tokenHash ? 'link' : 'invalid');
const accountEmail = ref('');
const visiblePassword = ref('');
const error = ref('');
const copyMessage = ref('');
const busy = computed(() => Boolean(authStore.operation));
const limitUntil = ref(0);
const now = ref(Date.now());
const timer = setInterval(() => { now.value = Date.now(); }, 1000);
const remaining = computed(() => Math.max(0, Math.ceil((limitUntil.value - Math.max(now.value, Date.now())) / 1000)));

function clearSecrets() {
  tokenHash = '';
  proof = undefined;
  candidate = '';
  saveWasUncertain = false;
  visiblePassword.value = '';
  copyMessage.value = '';
}
function invalidate() {
  clearSecrets();
  stage.value = 'invalid';
}
function onPageHide() {
  disposed = true;
  invalidate();
}
window.addEventListener('pagehide', onPageHide);
onBeforeRouteLeave(() => !busy.value);
onUnmounted(() => {
  disposed = true;
  clearSecrets();
  clearInterval(timer);
  window.removeEventListener('pagehide', onPageHide);
});
watch(() => authStore.user?.id, id => {
  if (proof && proof.userId !== id) {
    invalidate();
    error.value = 'Аккаунт изменился. Запросите новую ссылку для установки пароля.';
  }
});

async function confirmLink() {
  if (!tokenHash || stage.value !== 'link' || busy.value || remaining.value || disposed) return;
  authStore.operation = 'recovery_verify';
  const observation = observeAuthResponse('/verify:recovery');
  const report = startAuthDiagnostic('recovery_verify', 'password', 'verifying');
  error.value = '';
  try {
    await authService.waitForInitialization();
    if (disposed) return;
    const { data, error: verifyError, proof: confirmed } = await authService.verifyRecovery(tokenHash);
    if (verifyError) throw verifyError;
    if (!confirmed || !data.user) {
      invalidate();
      error.value = 'Не удалось подтвердить аккаунт. Проверьте корпоративную почту и запросите новую ссылку.';
      return;
    }
    if (disposed) return;
    tokenHash = '';
    proof = confirmed;
    accountEmail.value = data.user.email!;
    authStore.setSessionUser(data.user);
    authStore.clearOtp();
    stage.value = 'verified';
    // Generate exactly once after identity verification, and keep only in memory.
    candidate = generatePassword();
  } catch (failure) {
    if (disposed) return;
    const info = classifyAuthError(failure, 'recovery_verify', observation.response);
    report(info, observation.response);
    if (info.category === 'rate_limit') {
      limitUntil.value = Date.now() + Math.max(60_000, info.retryAfterMs ?? 0);
      error.value = 'Слишком много попыток. Подождите и попробуйте снова.';
    } else if (['timeout', 'network', 'server', 'hook'].includes(info.category)) {
      error.value = 'Не удалось подтвердить ссылку. Проверьте подключение и повторите попытку. Если ссылка уже использована, запросите новую.';
    } else {
      invalidate();
      error.value = 'Не удалось подтвердить ссылку.';
    }
  } finally {
    observation.finish();
    authStore.operation = null;
  }
}

async function createPassword() {
  if (!proof || !candidate || stage.value !== 'verified' || busy.value || remaining.value || disposed) return;
  const expected = proof;
  const password = candidate;
  authStore.operation = 'recovery_save';
  const observation = observeAuthResponse('/user:recovery');
  const report = startAuthDiagnostic('recovery_save', 'password', 'saving');
  error.value = '';
  try {
    const { data, error: saveError } = await authService.updateRecoveryPassword(expected, password, saveWasUncertain);
    if (saveError) throw saveError;
    if (!data.user || data.user.id !== expected.userId || proof !== expected || authStore.user?.id !== expected.userId) {
      throw new RecoverySessionChangedError();
    }
    if (disposed) return;
    visiblePassword.value = password;
    candidate = '';
    stage.value = 'done';
  } catch (failure) {
    if (disposed) return;
    const info = classifyAuthError(failure, 'recovery_save', observation.response);
    report(info, observation.response);
    // Only the same candidate may be retried after a response was lost.
    // A later native same_password response then proves it is current.
    if (observation.response.failure || observation.response.status === 200 ||
        observation.response.status === 408 ||
        (observation.response.status !== undefined && observation.response.status >= 500)) {
      saveWasUncertain = true;
    }
    if (failure instanceof RecoverySessionChangedError || info.category === 'invalid_session' || info.category === 'no_session' || observation.response.status === 401) {
      invalidate();
      error.value = 'Сеанс изменился или завершился. Запросите новую ссылку.';
    } else if (observation.response.status === 422 && (observation.response.samePassword || info.code === 'same_password')) {
      // A definitive first-attempt collision is not a newly created password.
      invalidate();
      error.value = 'Запросите новую ссылку для создания другого пароля.';
    } else if (info.category === 'rate_limit') {
      limitUntil.value = Date.now() + Math.max(60_000, info.retryAfterMs ?? 0);
      error.value = 'Слишком много попыток. Подождите перед повторным сохранением.';
    } else if (['network', 'timeout', 'server', 'hook', 'cancelled'].includes(info.category)) {
      error.value = 'Не удалось подтвердить сохранение пароля. Проверьте подключение и повторите сохранение.';
    } else {
      // A server-side policy may reject the password or require another
      // authentication step. Keep the candidate and never silently roll it.
      error.value = 'Сервис не подтвердил установку пароля. Повторите сохранение или запросите новую ссылку. Если ошибка повторится, обратитесь в поддержку.';
    }
  } finally {
    observation.finish();
    authStore.operation = null;
  }
}
async function copyPassword() {
  if (stage.value !== 'done' || !visiblePassword.value) return;
  try {
    await navigator.clipboard.writeText(visiblePassword.value);
    if (stage.value === 'done') copyMessage.value = 'Пароль скопирован.';
  } catch {
    copyMessage.value = 'Не удалось скопировать пароль. Выделите его и скопируйте вручную.';
  }
}
async function goToCalendar() {
  clearSecrets();
  await router.replace({ name: 'calendar' });
}
</script>

<style scoped src="../assets/auth-form.css"></style>
<style scoped>
.account-address { overflow-wrap: anywhere; font-weight: 700; }
.created-password { display: block; padding: 18px 8px; border: 1px solid #dcd0b7; border-radius: 14px; background: #fdf9ef; color: var(--color-auth-ink); text-align: center; font: 700 28px/1.3 monospace; letter-spacing: 2px; user-select: all; -webkit-user-select: all; }
</style>
