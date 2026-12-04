<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import AdminFiltersPanel from '../../components/admin/AdminFilters.vue'
import AdminThumbnail from '../../components/admin/AdminThumbnail.vue'
import { adminApi, adminClient, AdminError, adminIdentity, attachmentLinks } from '../../services/admin/api'
import { completionLabel, levelLabel, materialText, reviewNames, taskName, timeLabel } from '../../services/admin/presentation'
import type {
  AdminAttachment, AdminFilters, AdminIdentity, AdminLog, AdminMaterial, AdminQuery,
  AdminStats, AdminTask, ExportFormat, ExportScope,
} from '../../types/admin'
import './admin.css'

const router = useRouter()
const identity = ref<AdminIdentity>()
const tasks = ref<AdminTask[]>([])
const active = shallowRef<AdminTask>()
const rows = ref<AdminMaterial[]>([])
const stats = ref<AdminStats>()
const total = ref(0)
const page = ref(0)
const size = ref<30 | 50>(30)
const loading = ref(false)
const message = ref('')
const success = ref('')
const checked = reactive(new Set<string>())
const filters = ref<AdminFilters>({})
const search = ref({ p_name: '', p_email: '' })
const allPageChosen = computed(() => rows.value.length > 0 && rows.value.every(row => checked.has(row.id)))
const pages = computed(() => Math.max(1, Math.ceil(total.value / size.value)))
const sport = computed(() => active.value?.slug === 'task-07')
const materialStats = {
  submitted: 'Прислали материалы',
  attachments: 'Получено вложений',
} as const
const sportStats = {
  ...materialStats,
  basic: 'Базовый',
  advanced: 'Ровно 25 кило',
  team: 'Командный баланс',
  auto_pending: 'Ожидают автозачёта',
  completed: 'Зачтено',
  manual_pending: 'Ожидают модерации',
  approved: 'Одобрено командных работ',
} as const
const statsLabels = computed(() => sport.value ? sportStats : { ...materialStats, completed: 'Выполнили задание' })

const detailsDialog = ref<HTMLDialogElement>()
const details = ref<AdminMaterial>()
const personDialog = ref<HTMLDialogElement>()
const person = ref<AdminMaterial>()
const personRows = ref<AdminMaterial[]>()
const personLoading = ref(false)
const personError = ref('')
const photoDialog = ref<HTMLDialogElement>()
const photo = ref<AdminAttachment>()
const photoUrl = ref('')
const photoError = ref('')
const photoLoading = ref(false)
const approveDialog = ref<HTMLDialogElement>()
const awaitingApproval = ref<AdminMaterial>()
const actionBusy = ref(false)
const log = ref<AdminLog[]>()
const visibleLog = computed(() => log.value?.filter(entry => entry.action !== 'select_material'))
const logShown = ref(false)
const logLoading = ref(false)
const exportScope = ref<ExportScope>('filtered')
const exportFormat = ref<ExportFormat>('csv')
const exportProgress = ref('')
const exportBusy = ref(false)
const now = ref(Date.now())

const previewUrls = reactive(new Map<string, string>())
const unavailable = reactive(new Set<string>())
const pendingPreviews = new Set<string>()
const originalPreviews = new Set<string>()
let previewTimer: ReturnType<typeof setTimeout> | undefined
let currentPreview: AbortController | undefined
let currentPage: AbortController | undefined
let currentStats: AbortController | undefined
let currentPerson: AbortController | undefined
let currentPhoto: AbortController | undefined
let currentLog: AbortController | undefined
let currentExport: AbortController | undefined
let searchTimer: ReturnType<typeof setTimeout> | undefined
const lifetime = new AbortController()
let signingOut = false

function clearSensitiveData() {
  currentPage?.abort()
  currentStats?.abort()
  currentPerson?.abort()
  currentLog?.abort()
  currentExport?.abort()
  closePhoto()
  stopPreviews()
  detailsDialog.value?.close()
  personDialog.value?.close()
  approveDialog.value?.close()
  rows.value = []
  personRows.value = undefined
  details.value = person.value = awaitingApproval.value = undefined
  stats.value = log.value = undefined
  clearChecked()
}

function showFailure(error: unknown, fallback = 'Не удалось выполнить действие. Попробуйте ещё раз.') {
  if (lifetime.signal.aborted) return
  if (error instanceof AdminError && error.kind !== 'request') {
    clearSensitiveData()
    void router.replace({ name: 'admin-login', query: { reason: error.kind } })
    return
  }
  message.value = error instanceof Error ? error.message : fallback
}

async function initialize() {
  message.value = ''
  loading.value = true
  try {
    identity.value = await adminIdentity()
    if (lifetime.signal.aborted) return
    tasks.value = await adminApi.tasks(lifetime.signal)
    selectTask(tasks.value[0])
    if (!tasks.value.length) loading.value = false
  } catch (error) {
    if (!lifetime.signal.aborted) {
      showFailure(error)
      loading.value = false
    }
  }
}

function selectTask(task: AdminTask | undefined) {
  if (!task || active.value?.id === task.id) return
  active.value = task
  stats.value = log.value = undefined
  message.value = ''
  total.value = 0
  const resetScopedFilters = Boolean(filters.value.p_level || filters.value.p_review)
  if (resetScopedFilters) {
    filters.value.p_level = null
    filters.value.p_review = null
  }
  clearChecked()
  page.value = 0
  void loadStats()
  if (!resetScopedFilters) void loadPage()
  if (logShown.value) void loadLog()
}

function queryFilters(): AdminFilters {
  return {
    ...filters.value,
    ...search.value,
    p_from: filters.value.p_from || null,
    p_to: filters.value.p_to || null,
  }
}

function hasValidDates(query: AdminFilters) {
  return !query.p_from || !query.p_to || query.p_from <= query.p_to
}

async function loadPage() {
  if (!active.value) return
  currentPage?.abort()
  const query = queryFilters()
  if (!hasValidDates(query)) {
    loading.value = false
    message.value = 'Дата начала периода должна быть раньше даты окончания.'
    return
  }
  const controller = new AbortController()
  currentPage = controller
  loading.value = true
  message.value = ''
  rows.value = []
  try {
    const result = await adminApi.page({
      p_task_id: active.value.id, ...query, p_limit: size.value, p_offset: size.value * page.value,
    }, controller.signal)
    total.value = result.total ?? 0
    if (page.value >= pages.value) {
      page.value = pages.value - 1
      void loadPage()
      return
    }
    rows.value = result.rows
    now.value = Date.now()
  } catch (error) {
    if (!controller.signal.aborted) showFailure(error)
  } finally {
    if (currentPage === controller) loading.value = false
  }
}

async function loadStats() {
  if (!active.value) return
  currentStats?.abort()
  const controller = new AbortController()
  currentStats = controller
  try {
    stats.value = await adminApi.stats(active.value.id, controller.signal)
  } catch (error) {
    if (!controller.signal.aborted) showFailure(error)
  }
}

function resetPage() {
  page.value = 0
  void loadPage()
}

watch(() => [filters.value.p_name, filters.value.p_email], () => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    search.value = { p_name: filters.value.p_name ?? '', p_email: filters.value.p_email ?? '' }
    resetPage()
  }, 300)
})
watch(() => [filters.value.p_from, filters.value.p_to, filters.value.p_status, filters.value.p_attachments,
  filters.value.p_level, filters.value.p_review, size.value], resetPage)

function pageStep(delta: number) {
  page.value += delta
  void loadPage()
}

function toggleChecked(id: string, selected: boolean) {
  if (selected && checked.size >= 500 && !checked.has(id)) {
    message.value = 'Можно выбрать до 500 материалов. Выгрузите их частями.'
    return
  }
  if (selected) {
    checked.add(id)
    exportScope.value = 'selected'
  } else {
    checked.delete(id)
    if (!checked.size) clearChecked()
  }
}

function clearChecked() {
  checked.clear()
  if (exportScope.value === 'selected') exportScope.value = 'filtered'
}

function stopPreviews() {
  clearTimeout(previewTimer)
  previewTimer = undefined
  currentPreview?.abort()
  currentPreview = undefined
  pendingPreviews.clear()
  originalPreviews.clear()
  previewUrls.clear()
  unavailable.clear()
}

function queuePreview(id: string) {
  if (previewUrls.has(id) || unavailable.has(id)) return
  pendingPreviews.add(id)
  if (!previewTimer && !currentPreview) previewTimer = setTimeout(() => void flushPreviews(), 70)
}

// Storage image transformations are optional. Reuse the signed original for
// a scaled preview when a transformed image is missing or fails to load.
function queueOriginalPreview(id: string) {
  previewUrls.delete(id)
  if (originalPreviews.has(id)) {
    unavailable.add(id)
    return
  }
  originalPreviews.add(id)
  queuePreview(id)
}

async function flushPreviews() {
  previewTimer = undefined
  const controller = new AbortController()
  currentPreview = controller
  try {
    while (pendingPreviews.size && !controller.signal.aborted) {
      const pending = [...pendingPreviews]
      const original = originalPreviews.has(pending[0]!)
      const ids = pending.filter(id => originalPreviews.has(id) === original).slice(0, 30)
      ids.forEach(id => pendingPreviews.delete(id))
      try {
        const result = await attachmentLinks(ids, original ? 'original' : 'preview', controller.signal)
        controller.signal.throwIfAborted()
        Object.entries(result.links).forEach(([id, url]) => previewUrls.set(id, url))
        result.missing.forEach(queueOriginalPreview)
      } catch (error) {
        if (controller.signal.aborted) return
        if (error instanceof AdminError && error.kind !== 'request') {
          showFailure(error)
          return
        }
        ids.forEach(queueOriginalPreview)
      }
    }
  } finally {
    if (currentPreview === controller) currentPreview = undefined
  }
}

async function showDetails(row: AdminMaterial) {
  details.value = row
  await nextTick()
  detailsDialog.value?.showModal()
}

function resetClosedDetails() {
  if (detailsDialog.value?.open) return
  details.value = undefined
  stopPreviews()
}

function resetClosedPerson() {
  if (personDialog.value?.open) return
  currentPerson?.abort()
  person.value = undefined
  personRows.value = undefined
  stopPreviews()
}

async function showPerson(row: AdminMaterial) {
  currentPerson?.abort()
  const controller = new AbortController()
  currentPerson = controller
  person.value = row
  personRows.value = undefined
  personError.value = ''
  personLoading.value = true
  await nextTick()
  personDialog.value?.showModal()
  try {
    personRows.value = (await adminApi.page({ p_user_id: row.user_id }, controller.signal)).rows
  } catch (error) {
    if (!controller.signal.aborted) {
      if (error instanceof AdminError && error.kind !== 'request') showFailure(error)
      else personError.value = 'Не удалось получить карточку участника.'
    }
  } finally {
    if (currentPerson === controller) personLoading.value = false
  }
}

function closePhoto() {
  currentPhoto?.abort()
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  photoUrl.value = ''
  photo.value = undefined
  photoDialog.value?.close()
}

function resetClosedPhoto() {
  if (!photoDialog.value?.open) closePhoto()
}

async function showPhoto(file: AdminAttachment) {
  currentPhoto?.abort()
  if (photoUrl.value) URL.revokeObjectURL(photoUrl.value)
  photoUrl.value = ''
  photo.value = file
  photoError.value = ''
  photoLoading.value = true
  const controller = new AbortController()
  currentPhoto = controller
  await nextTick()
  if (!photoDialog.value?.open) photoDialog.value?.showModal()
  try {
    const { originalPhoto } = await import('../../services/admin/export')
    const blob = await originalPhoto(file.id, controller.signal)
    controller.signal.throwIfAborted()
    photoUrl.value = URL.createObjectURL(new Blob([blob], { type: file.mime }))
  } catch (error) {
    if (controller.signal.aborted) return
    if (error instanceof AdminError && error.kind !== 'request') showFailure(error)
    else photoError.value = 'Файл недоступен. Попробуйте открыть его снова.'
  } finally {
    if (currentPhoto === controller) photoLoading.value = false
  }
}

async function chooseApproval(row: AdminMaterial) {
  awaitingApproval.value = row
  await nextTick()
  approveDialog.value?.showModal()
}

async function approve() {
  const row = awaitingApproval.value
  if (!row || actionBusy.value) return
  actionBusy.value = true
  message.value = success.value = ''
  try {
    const result = await adminApi.approve(row.task_id, row.id)
    if (lifetime.signal.aborted) return
    approveDialog.value?.close()
    success.value = result.already_approved ? 'Эту работу уже одобрили.' : 'Работа одобрена. Прогресс участника обновлён.'
    await refresh()
  } catch (error) {
    approveDialog.value?.close()
    showFailure(error)
  } finally {
    actionBusy.value = false
  }
}

async function loadLog() {
  if (!active.value) return
  currentLog?.abort()
  const controller = new AbortController()
  currentLog = controller
  logLoading.value = true
  try {
    log.value = await adminApi.log(active.value.id, controller.signal)
  } catch (error) {
    if (!controller.signal.aborted) showFailure(error)
  } finally {
    if (currentLog === controller) logLoading.value = false
  }
}

function toggleLog() {
  logShown.value = !logShown.value
  if (logShown.value) void loadLog()
}

async function refresh() {
  await Promise.all([loadPage(), loadStats(), ...(logShown.value ? [loadLog()] : [])])
}

async function exportMaterials(scope: ExportScope, format: ExportFormat, userId?: string) {
  if (exportBusy.value || (!userId && !active.value)) return
  const query: AdminQuery = userId ? { p_user_id: userId } : { p_task_id: active.value!.id }
  if (scope === 'filtered') {
    Object.assign(query, queryFilters(), { p_name: filters.value.p_name, p_email: filters.value.p_email })
    if (!hasValidDates(query)) {
      message.value = 'Проверьте даты периода выгрузки.'
      return
    }
  }
  if (scope === 'selected') {
    query.p_ids = [...checked]
    if (!query.p_ids.length) return
  }
  const controller = new AbortController()
  currentExport = controller
  exportBusy.value = true
  exportProgress.value = 'Запрашиваем выгрузку…'
  message.value = success.value = ''
  try {
    const { runAdminExport } = await import('../../services/admin/export')
    const result = await runAdminExport(query, scope, format, controller.signal, progress => { exportProgress.value = progress })
    success.value = result.failures
      ? `Подготовлен неполный архив. Недоступных фотографий: ${result.failures}. Список находится в errors.txt.`
      : `Файл передан браузеру. Материалов: ${result.rows}.`
    exportProgress.value = success.value
  } catch (error) {
    exportProgress.value = controller.signal.aborted ? 'Выгрузка отменена.' : 'Выгрузка прервана.'
    if (!controller.signal.aborted) {
      showFailure(error)
      exportProgress.value = message.value || exportProgress.value
    }
  } finally {
    exportBusy.value = false
    if (logShown.value && !lifetime.signal.aborted) void loadLog()
  }
}

function remaining(row: AdminMaterial) {
  const minutes = Math.ceil((Date.parse(row.auto_complete_at ?? '') - now.value) / 60_000)
  if (!(minutes > 0)) return ''
  return `Осталось ${Math.floor(minutes / 60)} ч ${minutes % 60} мин`
}

async function checkAccess() {
  if (document.visibilityState !== 'visible' || signingOut || !identity.value) return
  try {
    await adminIdentity()
  } catch (error) {
    if (error instanceof AdminError && error.kind !== 'request') showFailure(error)
  }
}

async function signOut() {
  if (signingOut) return
  signingOut = true
  clearSensitiveData()
  try {
    const { error } = await adminClient.auth.signOut({ scope: 'local' })
    if (error) throw error
    await router.replace({ name: 'admin-login' })
  } catch {
    signingOut = false
    message.value = 'Не удалось выйти. Повторите попытку.'
  }
}

const subscription = adminClient.auth.onAuthStateChange(event => {
  if (event === 'SIGNED_OUT' && !signingOut) {
    showFailure(new AdminError('session', 'Сессия истекла. Войдите снова.'))
  }
}).data.subscription
const timer = setInterval(() => { now.value = Date.now() }, 30_000)
onMounted(() => {
  document.addEventListener('visibilitychange', checkAccess)
  void initialize()
})
onBeforeUnmount(() => {
  lifetime.abort()
  subscription.unsubscribe()
  clearInterval(timer)
  clearTimeout(searchTimer)
  document.removeEventListener('visibilitychange', checkAccess)
  clearSensitiveData()
})
</script>

<template>
  <main class="manager-shell">
    <header class="manager-header">
      <div class="manager-inner manager-row manager-between">
        <h1>Кабинет менеджера</h1>
        <div class="manager-row">
          <span v-if="identity" class="manager-block">{{ identity.email }} · {{ identity.role === 'admin' ? 'Администратор' : 'Менеджер' }}</span>
          <button type="button" @click="signOut">Выйти</button>
        </div>
      </div>
    </header>

    <div class="manager-inner manager-content">
      <div v-if="message" class="manager-row">
        <p class="manager-error" role="alert">{{ message }}</p>
        <button v-if="!active" type="button" @click="initialize">Повторить</button>
      </div>
      <p v-if="success" class="manager-notice" role="status">{{ success }}</p>
      <p v-if="!active && loading" role="status">Загружаем кабинет…</p>

      <nav v-if="tasks.length" class="manager-row manager-nav" aria-label="Задания">
        <button v-for="task in tasks" :key="task.id" type="button" :aria-pressed="active?.id === task.id" @click="selectTask(task)">
          <span class="manager-muted">{{ task.day }} декабря{{ task.mandatory ? ' · Обязательное' : '' }}</span>
          <span>{{ taskName(task) }}</span>
        </button>
      </nav>

      <template v-if="active">
        <dl v-if="stats" class="manager-counts" aria-label="Статистика задания">
          <div v-for="(label, key) in statsLabels" :key="key"><dt>{{ label }}</dt><dd>{{ key === 'auto_pending' ? stats.auto_pending + stats.auto_due : stats[key] }}</dd></div>
        </dl>

        <section class="manager-panel manager-stack" aria-labelledby="filters-title">
          <div class="manager-row manager-between">
            <h2 id="filters-title">Поиск и фильтры</h2>
            <button type="button" @click="refresh">Обновить</button>
          </div>
          <AdminFiltersPanel v-model="filters" :sport="sport" />
        </section>

        <section class="manager-panel manager-stack" aria-labelledby="materials-title">
          <div class="manager-row manager-between">
            <h2 id="materials-title">Материалы <span class="manager-muted">{{ total }}</span></h2>
            <span class="manager-muted">Даты и время указаны по Москве</span>
          </div>
          <div class="manager-row">
            <label><span id="manager-export-scope-label">Выгрузить</span>
              <select v-model="exportScope" aria-labelledby="manager-export-scope-label">
                <option value="filtered">По фильтрам</option>
                <option value="selected">Выбранные ({{ checked.size }})</option>
                <option value="task">Всё задание</option>
              </select>
            </label>
            <label><span id="manager-export-format-label">Формат</span>
              <select v-model="exportFormat" aria-labelledby="manager-export-format-label"><option value="csv">CSV</option><option value="zip">ZIP</option></select>
            </label>
            <button class="manager-primary" type="button" :disabled="exportBusy || (exportScope === 'selected' && !checked.size)"
              @click="exportMaterials(exportScope, exportFormat)">Выгрузить</button>
            <button v-if="exportBusy" type="button" @click="currentExport?.abort()">Отменить выгрузку</button>
            <button v-if="checked.size" type="button" @click="clearChecked">Снять выбор</button>
            <p v-if="exportBusy || (exportProgress && !success)" class="manager-muted" role="status">{{ exportProgress }}</p>
          </div>
          <p v-if="loading" role="status">Загружаем материалы…</p>
          <p v-else-if="!rows.length">Материалы не найдены.</p>

          <div v-else class="manager-scroll">
            <table class="manager-table">
              <thead>
                <tr>
                  <th scope="col"><input type="checkbox" :checked="allPageChosen" aria-label="Выбрать всю страницу"
                    @change="rows.forEach(row => toggleChecked(row.id, ($event.target as HTMLInputElement).checked))"></th>
                  <th scope="col">Участник</th><th scope="col">Отправлено</th><th scope="col">Ответ</th>
                  <th scope="col">Фотографии</th><th scope="col">Статус</th><th scope="col">Просмотр</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="row in rows" :key="row.id">
                  <td><input type="checkbox" :checked="checked.has(row.id)" :aria-label="`Выбрать материал ${row.full_name || row.email}`"
                    @change="toggleChecked(row.id, ($event.target as HTMLInputElement).checked)"></td>
                  <td class="manager-block">
                    <button type="button" class="manager-link" @click="showPerson(row)">{{ row.full_name || 'Карточка участника' }}</button>
                    <p class="manager-muted">{{ row.email }}</p>
                  </td>
                  <td>{{ timeLabel(row.submitted_at) }}</td>
                  <td class="manager-wide"><p class="manager-answer manager-summary">{{ materialText(row) || '—' }}</p></td>
                  <td>{{ row.attachments.length }}</td>
                  <td class="manager-wide">
                    <p>{{ completionLabel(row) }}</p>
                    <p v-if="row.level" class="manager-muted">{{ levelLabel(row.level) }}</p>
                    <p v-if="row.review !== 'completed'" class="manager-muted">{{ reviewNames[row.review] }}</p>
                    <p v-if="row.status !== 'completed' && remaining(row)" class="manager-muted">
                      Зачёт с {{ timeLabel(row.auto_complete_at) }} {{ remaining(row) }}
                    </p>
                    <p v-if="row.approved_at" class="manager-muted">{{ timeLabel(row.approved_at) }} · {{ row.approved_by }}</p>
                  </td>
                  <td>
                    <div class="manager-row">
                      <button type="button" @click="showDetails(row)">Ответ</button>
                      <button v-if="row.review === 'manual_pending'" type="button" class="manager-primary"
                        :disabled="actionBusy || !row.attachments.length" @click="chooseApproval(row)">Одобрить</button>
                    </div>
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          <div class="manager-row manager-between">
            <label>Строк на странице<select v-model="size"><option :value="30">30</option><option :value="50">50</option></select></label>
            <div class="manager-row">
              <button type="button" :disabled="loading || page === 0" @click="pageStep(-1)">Назад</button>
              <span>{{ page + 1 }} из {{ pages }}</span>
              <button type="button" :disabled="loading || page + 1 >= pages" @click="pageStep(1)">Далее</button>
            </div>
          </div>
        </section>

        <section class="manager-panel manager-stack">
          <button type="button" :aria-expanded="logShown" @click="toggleLog">Журнал действий по заданию</button>
          <div v-if="logShown">
            <p v-if="logLoading" role="status">Загружаем журнал…</p>
            <p v-else-if="!visibleLog?.length">Действий пока нет.</p>
            <ol v-else class="manager-log">
              <li v-for="entry in visibleLog" :key="entry.id">
                {{ timeLabel(entry.happened_at) }} · {{ entry.actor }}
                {{ entry.action === 'approve_team' ? 'одобрил командную работу'
                  : `запросил выгрузку ${entry.metadata.format?.toUpperCase() ?? ''}` }}
                <span v-if="entry.material_id" class="manager-muted">· {{ entry.material_id }}</span>
              </li>
            </ol>
          </div>
        </section>
      </template>
    </div>

    <dialog ref="detailsDialog" aria-labelledby="details-title" @close="resetClosedDetails">
      <div v-if="details" class="manager-stack">
        <div class="manager-row manager-between">
          <h2 id="details-title">Ответ участника</h2><form method="dialog"><button>Закрыть</button></form>
        </div>
        <p class="manager-block">{{ details.full_name }} · {{ details.email }} · {{ timeLabel(details.submitted_at) }}</p>
        <p class="manager-answer">{{ materialText(details) || 'Текстового ответа нет.' }}</p>
        <div v-if="details.attachments.length" class="manager-gallery" role="group" aria-label="Фотографии">
          <AdminThumbnail v-for="file in details.attachments" :key="file.id" :file="file"
            :url="previewUrls.get(file.id)" :unavailable="unavailable.has(file.id)"
            @visible="queuePreview" @fallback="queueOriginalPreview" @open="showPhoto" />
        </div>
      </div>
    </dialog>

    <dialog ref="personDialog" aria-labelledby="participant-title" @close="resetClosedPerson">
      <div v-if="person" class="manager-stack">
        <div class="manager-row manager-between">
          <h2 id="participant-title">{{ person.full_name || 'Материалы участника' }}</h2>
          <form method="dialog"><button>Закрыть</button></form>
        </div>
        <p>{{ person.email }}</p>
        <p v-if="personLoading" role="status">Загружаем материалы…</p>
        <p v-else-if="personError" class="manager-error" role="alert">{{ personError }}</p>
        <div v-else-if="personRows?.length" class="manager-stack">
          <div class="manager-row">
            <button type="button" :disabled="exportBusy" @click="exportMaterials('participant', 'csv', person.user_id)">Выгрузить CSV</button>
            <button type="button" :disabled="exportBusy" @click="exportMaterials('participant', 'zip', person.user_id)">Выгрузить ZIP</button>
            <button v-if="exportBusy" type="button" @click="currentExport?.abort()">Отменить выгрузку</button>
          </div>
          <p v-if="exportProgress" role="status">{{ exportProgress }}</p>
          <article v-for="row in personRows" :key="row.id" class="manager-panel manager-stack">
            <h2>{{ row.day }} декабря · {{ taskName(row) }}</h2>
            <p class="manager-muted">{{ timeLabel(row.submitted_at) }} · {{ completionLabel(row) }}</p>
            <p class="manager-answer">{{ materialText(row) || 'Текстового ответа нет.' }}</p>
            <div v-if="row.attachments.length" class="manager-gallery" role="group" aria-label="Фотографии">
              <AdminThumbnail v-for="file in row.attachments" :key="file.id" :file="file"
                :url="previewUrls.get(file.id)" :unavailable="unavailable.has(file.id)"
                @visible="queuePreview" @fallback="queueOriginalPreview" @open="showPhoto" />
            </div>
          </article>
        </div>
        <p v-else>Материалы не найдены.</p>
      </div>
    </dialog>

    <dialog ref="photoDialog" aria-labelledby="photo-title" @close="resetClosedPhoto">
      <div v-if="photo" class="manager-stack">
        <div class="manager-row manager-between">
          <h2 id="photo-title" class="manager-block">{{ photo.name }}</h2>
          <form method="dialog"><button>Закрыть</button></form>
        </div>
        <p v-if="photoLoading" role="status">Загружаем оригинал…</p>
        <div v-else-if="photoError && !photoUrl" class="manager-row">
          <p class="manager-error" role="alert">{{ photoError }}</p>
          <button type="button" @click="showPhoto(photo)">Повторить</button>
        </div>
        <template v-else-if="photoUrl">
          <img v-if="!photoError" class="manager-original" :src="photoUrl" :alt="photo.name"
            @error="photoError = 'Не удалось отобразить фотографию.'">
          <p v-else class="manager-error" role="alert">{{ photoError }}</p>
          <a :href="photoUrl" :download="photo.name">Скачать оригинал</a>
        </template>
      </div>
    </dialog>

    <dialog ref="approveDialog" aria-labelledby="approve-title">
      <div v-if="awaitingApproval" class="manager-stack">
        <h2 id="approve-title">Одобрить командную работу?</h2>
        <p>{{ awaitingApproval.full_name || awaitingApproval.email }} получит зачёт за спортивное задание.</p>
        <form method="dialog" class="manager-row">
          <button autofocus :disabled="actionBusy">Отмена</button>
          <button type="button" class="manager-primary" :disabled="actionBusy" @click="approve">
            {{ actionBusy ? 'Одобряем…' : 'Подтвердить одобрение' }}
          </button>
        </form>
      </div>
    </dialog>
  </main>
</template>
