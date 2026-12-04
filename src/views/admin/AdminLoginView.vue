<script setup lang="ts">
import { ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { adminClient, adminIdentity, AdminError } from '../../services/admin/api'
import './admin.css'

const route = useRoute()
const router = useRouter()
const email = ref('')
const password = ref('')
const saving = ref(false)
const error = ref(route.query.reason === 'access' ? 'Доступ менеджера отсутствует или отозван.'
  : route.query.reason === 'request' ? 'Не удалось проверить доступ. Проверьте подключение.' : '')

async function signIn() {
  if (saving.value) return
  saving.value = true
  error.value = ''
  try {
    const result = await adminClient.auth.signInWithPassword({ email: email.value.trim(), password: password.value })
    if (result.error) {
      error.value = result.error.status && result.error.status < 500
        ? 'Не удалось войти. Проверьте email и пароль.' : 'Не удалось подключиться. Попробуйте ещё раз.'
      return
    }
    try {
      await adminIdentity()
    } catch (failure) {
      if (failure instanceof AdminError && failure.kind === 'access') {
        await adminClient.auth.signOut({ scope: 'local' })
      }
      throw failure
    }
    await router.replace({ name: 'admin-dashboard' })
  } catch (failure) {
    error.value = failure instanceof AdminError ? failure.message : 'Не удалось войти. Попробуйте ещё раз.'
  } finally {
    password.value = ''
    saving.value = false
  }
}
</script>

<template>
  <main class="manager-shell manager-login">
    <form class="manager-panel" @submit.prevent="signIn">
      <h1>Кабинет менеджера</h1>
      <label>Email<input v-model="email" type="email" autocomplete="username" required maxlength="250"></label>
      <label>Пароль<input v-model="password" type="password" autocomplete="current-password" required></label>
      <p v-if="error" class="manager-error" role="alert">{{ error }}</p>
      <button class="manager-primary" :disabled="saving" type="submit">{{ saving ? 'Входим…' : 'Войти' }}</button>
    </form>
  </main>
</template>
