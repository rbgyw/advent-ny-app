
import {
  createRouter,
  createWebHistory,
} from 'vue-router'
import { watch } from 'vue'
import { navigationPending, navigationError, navigationDestination, screenPending, screenError, screenBackground, screenBackgroundLayer } from './status'
import { reportNavigationFailure, reportResourceFailure } from '../utils/resource-diagnostics'


const SplashView = () => import('../views/SplashView.vue')
const RulesView = () => import('../views/RulesView.vue')

const AuthView = () => import('../views/AuthView.vue')
const CalendarView = () => import('../views/CalendarView.vue')
const TaskView = () => import('../views/TaskView.vue')

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 }
  },

  routes: [
    {
      path: '/rules',
      name: 'rules',
      component: RulesView,
    },
    {
      path: '/',
      name: 'splash',
      component: SplashView,
    },
    {
      path: '/auth',
      name: 'auth',
      component: AuthView,
      meta: {
        requiresGuest: true,
      },
    },
    {
      path: '/auth/password',
      name: 'auth-password',
      component: () => import('../views/PasswordAuthView.vue'),
      meta: { requiresGuest: true },
    },
    {
      path: '/auth/password/request',
      name: 'auth-password-request',
      component: () => import('../views/PasswordRequestView.vue'),
      meta: { initializeAuth: true },
    },
    {
      path: '/auth/password/setup',
      name: 'auth-password-setup',
      component: () => import('../views/PasswordSetupView.vue'),
      meta: { initializeAuth: true },
    },
    {
      path: '/calendar',
      name: 'calendar',
      component: CalendarView,
      meta: {
        requiresAuth: true,
      },
    },
    {
      path: '/admin/login',
      name: 'admin-login',
      component: () => import('../views/admin/AdminLoginView.vue'),
    },
    {
      path: '/admin',
      name: 'admin-dashboard',
      component: () => import('../views/admin/AdminDashboardView.vue'),
      beforeEnter: async () => {
        const { adminIdentity, AdminError } = await import('../services/admin/api')
        try {
          await adminIdentity()
        } catch (error) {
          const reason = error instanceof AdminError ? error.kind : 'request'
          return { name: 'admin-login', query: { reason } }
        }
      },
    },
    {
      path: '/task/:id',
      name: 'task',
      component: TaskView,
      meta: {
        requiresAuth: true,
      },
    },
  ],
})

let navigationTimer: ReturnType<typeof setTimeout> | undefined;
router.beforeEach(to => {
  clearTimeout(navigationTimer);
  navigationTimer = setTimeout(() => {
    if (to.fullPath !== navigationDestination.value || !navigationPending.value) return;
    reportResourceFailure('navigation', 'timeout', undefined, true);
    navigationPending.value = false;
    navigationError.value = 'Не удалось завершить переход. Обновите страницу и попробуйте снова.';
  }, 30_000);
  navigationDestination.value = to.fullPath
  navigationError.value = ''
  navigationPending.value = true
  screenPending.value = true
  screenError.value = null
  screenBackground.value = ''
  screenBackgroundLayer.value = undefined
})
router.afterEach((to, _from, failure) => {
  if (to.fullPath !== navigationDestination.value) return
  clearTimeout(navigationTimer)
  navigationPending.value = false
  if (failure) screenPending.value = false
})
router.onError((error, to) => {
  if (to.fullPath !== navigationDestination.value) return
  clearTimeout(navigationTimer)
  reportNavigationFailure(error)
  navigationPending.value = false
  navigationError.value = 'Не удалось открыть страницу. Не загрузился код приложения или произошла ошибка. Попробуйте обновить страницу.'
})

let watchingAuth = false
router.beforeEach(async (to) => {
  if (!to.meta.requiresAuth && !to.meta.requiresGuest && !to.meta.initializeAuth) return
  const { useAuthStore } = await import('../stores/auth')
  const authStore = useAuthStore()

  if (!watchingAuth) {
    watchingAuth = true
    let lastRestoreAttempt = 0
    const retryUnavailableSession = () => {
      // Do not race recovery links or explicit sign-in/password operations.
      const current = router.currentRoute.value
      if (current.meta.initializeAuth || !authStore.sessionUnavailable || authStore.operation || authStore.restoring) return
      if (Date.now() - lastRestoreAttempt < 5000) return
      lastRestoreAttempt = Date.now()
      void authStore.initialize()
    }
    window.addEventListener('online', retryUnavailableSession)
    window.addEventListener('focus', retryUnavailableSession)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') retryUnavailableSession()
    })
    watch(() => authStore.isAuthenticated, authenticated => {
      const current = router.currentRoute.value
      if (!authenticated && current.meta.requiresAuth) {
        void router.replace({ name: 'auth', query: { redirect: current.fullPath } })
      }
    })
  }

  // Дожидаемся восстановления сессии
  if (!authStore.initialized || (to.meta.requiresAuth && authStore.sessionUnavailable)) {
    await authStore.initialize()
  }

  // Неавторизованный пользователь
  if (to.meta.requiresAuth && !authStore.isAuthenticated) {
    return {
      name: 'auth',
      query: {
        redirect: to.fullPath,
      },
    }
  }

  // Авторизованный пользователь на странице входа
  if (to.meta.requiresGuest && authStore.isAuthenticated) {
    const redirect = to.query.redirect

    if (
      typeof redirect === 'string' &&
      redirect.startsWith('/') &&
      !redirect.startsWith('//') &&
      !redirect.startsWith('/\\')
    ) {
      return redirect
    }

    return {
      name: 'calendar',
    }
  }
})

export default router
