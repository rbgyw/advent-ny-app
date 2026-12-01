<script setup lang="ts">
import FormField from './ui/FormField.vue';
import AppButton from './ui/AppButton.vue';
import PageLayout from './ui/PageLayout.vue';
import AppHeader from './ui/AppHeader.vue';
import { ref } from 'vue'
import { RouterLink } from 'vue-router'
import type { RegistrationFormData } from '../types/registration'
import { getAuthEmailError } from '../utils/email-policy'

defineProps<{ loading: boolean; error: string | null; canEnterCode?: boolean; remaining?: number }>()
const emit = defineEmits<{ submit: [data: RegistrationFormData]; login: []; code: [] }>()
const draft = defineModel<RegistrationFormData>('draft', {
  default: () => ({ email: '', fullName: '', workplace: '', consent: false }),
})
const validationError = ref('')
const workplaces = [
  'Завод в Пушкине', 'Завод в Оболенске', 'R&D Стрельна', 'R&D Кирочная',
  'Офис Санкт-Петербург', 'Офис Москва', 'ПП Возрождения', 'ПП Оптиков',
  'Региональный сотрудник', 'Другое',
]

function submit() {
  validationError.value = ''
  if (!draft.value.fullName.trim() || !draft.value.workplace || !draft.value.consent) {
    validationError.value = 'Заполните все поля и подтвердите согласие.'
    return
  }
  const emailError = getAuthEmailError(draft.value.email)
  if (emailError) {
    validationError.value = emailError
    return
  }
  emit('submit', {
    email: draft.value.email.trim().toLowerCase(),
    fullName: draft.value.fullName.trim(), workplace: draft.value.workplace, consent: true,
  })
}
</script>

<template>
  <PageLayout background-variant="warm" class="auth-page">
    <div class="auth-layout">
      <AppHeader class="auth-header">
        <RouterLink to="/rules" class="auth-back" aria-label="Вернуться к правилам"><span aria-hidden="true"></span></RouterLink>
        <p>ГЕРОФАРМ</p>
      </AppHeader>
      <section class="auth-card" aria-labelledby="auth-title">
        <h1 id="auth-title">Регистрация</h1>
        <p class="auth-intro">Присоединяйтесь к новогоднему адвенту.<br />Все поля обязательны для заполнения.</p>
        <form @submit.prevent="submit" @input="validationError = ''" :aria-busy="loading">
          <fieldset :disabled="loading">
            <FormField class="name-field" for-id="register-name" label="ФИО">
              <input id="register-name" v-model="draft.fullName" autocomplete="name" placeholder="Иванов Иван Иванович" required />
            </FormField>
            <FormField class="email-field" for-id="register-email" label="Корпоративная почта">
              <input id="register-email" v-model="draft.email" type="email" autocomplete="email" autocapitalize="none" spellcheck="false" placeholder="ivan.ivanov@geropharm.com" aria-describedby="register-email-hint" required />
              <p id="register-email-hint" class="auth-hint">Укажите корпоративную почту — на неё придёт код подтверждения.</p>
            </FormField>
            <FormField class="workplace-field" for-id="register-workplace" label="Площадка">
              <div class="auth-select">
                <select id="register-workplace" v-model="draft.workplace" :class="{ placeholder: !draft.workplace }" required>
                  <option value="" disabled>Выберите свою площадку</option>
                  <option v-for="item in workplaces" :key="item" :value="item">{{ item }}</option>
                </select>
              </div>
            </FormField>
            <div class="auth-consent">
              <label class="auth-consent-label" for="register-consent">
                <input id="register-consent" v-model="draft.consent" type="checkbox" :aria-describedby="!draft.consent ? 'register-consent-hint' : undefined" required />
                <span>Я даю свое согласие на обработку персональных данных для того, чтобы организаторы адвент-календаря могли связаться со мной для получения подарка</span>
              </label>
              <p v-if="!draft.consent" id="register-consent-hint" class="auth-consent-hint">Для регистрации необходимо ваше согласие.</p>
            </div>
            <p v-if="validationError || error" class="auth-error" role="alert">{{ validationError || error }}</p>
            <AppButton :loading="loading" class="auth-submit" type="submit" :disabled="Boolean(remaining)">{{ loading ? 'Подождите...' : remaining ? `Отправить повторно через ${remaining} с` : 'Зарегистрироваться' }}</AppButton>
            <AppButton v-if="canEnterCode" class="auth-enter-code" type="button" @click="emit('code')">Уже получили код? Ввести код</AppButton>
          </fieldset>
        </form>
      </section>
      <AppButton class="auth-login" type="button" :disabled="loading" @click="emit('login')">Уже есть аккаунт? Войти</AppButton>
    </div>
  </PageLayout>
</template>

<style scoped src="../assets/auth-form.css"></style>
