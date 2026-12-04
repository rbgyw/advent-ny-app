import { createClient } from '@supabase/supabase-js'
import { createAuthFetch } from '../../lib/auth-transport'
import { createAuthStorage } from '../../lib/auth-storage'
import type {
  AdminIdentity, AdminLog, AdminMaterialPage, AdminQuery, AdminStats, AdminTask,
  AttachmentLinks, ExportFormat, ExportScope,
} from '../../types/admin'

const base = import.meta.env.VITE_SUPABASE_URL
const anon = import.meta.env.VITE_SUPABASE_ANON_KEY

// A manager login and logout are independent of the participant OTP session.
export const adminClient = createClient(base, anon, {
  auth: { storageKey: 'advent-manager-auth', storage: createAuthStorage(), detectSessionInUrl: false },
  global: { fetch: createAuthFetch(base) },
})

export class AdminError extends Error {
  readonly kind: 'access' | 'session' | 'request'

  constructor(kind: AdminError['kind'], message: string) {
    super(message)
    this.kind = kind
  }
}

type Rpc = 'admin_session' | 'admin_list_tasks' | 'admin_task_stats' | 'admin_material_page' |
  'admin_task_log' | 'admin_approve_team' | 'admin_request_export'

async function rpc<T>(name: Rpc, args: object = {}, signal?: AbortSignal): Promise<T> {
  const query = adminClient.rpc(name, args)
  const { data, error, status } = await (signal ? query.abortSignal(signal) : query)
  signal?.throwIfAborted()
  if (error) {
    if (status === 401) throw new AdminError('session', 'Сессия истекла. Войдите снова.')
    if (name === 'admin_approve_team' && error.code === '42501' &&
      error.message === 'Задание с фотографией ожидает проверки.') {
      throw new AdminError('request', 'Сервер отклонил одобрение. Задание с фотографией ожидает проверки.')
    }
    if (status === 403 || error.code === '42501') throw new AdminError('access', 'Доступ менеджера отсутствует или отозван.')
    const message = name === 'admin_approve_team' && error.code === '22023'
      ? 'Работу нельзя одобрить. Проверьте статус, срок отправки и наличие фотографии.'
      : 'Не удалось выполнить запрос. Попробуйте ещё раз.'
    throw new AdminError('request', message)
  }
  return data as T
}

export async function adminIdentity(): Promise<AdminIdentity> {
  const { data: { session }, error } = await adminClient.auth.getSession()
  if (error && error.status !== 400 && error.status !== 401 && error.status !== 403) {
    throw new AdminError('request', 'Не удалось восстановить сессию. Проверьте подключение.')
  }
  if (!session) throw new AdminError('session', 'Войдите в кабинет менеджера.')
  return rpc('admin_session')
}

export const adminApi = {
  tasks: (signal?: AbortSignal) => rpc<AdminTask[]>('admin_list_tasks', {}, signal),
  page: (query: AdminQuery, signal?: AbortSignal) => rpc<AdminMaterialPage>('admin_material_page', query, signal),
  stats: (taskId: number, signal?: AbortSignal) => rpc<AdminStats>('admin_task_stats', { p_task_id: taskId }, signal),
  log: (taskId: number, signal?: AbortSignal) => rpc<AdminLog[]>('admin_task_log', { p_task_id: taskId }, signal),
  approve: (taskId: number, materialId: string) => rpc<{ approved_at: string; already_approved: boolean }>('admin_approve_team', {
    p_task_id: taskId, p_material_id: materialId,
  }),
  exportRequest: (query: AdminQuery, scope: ExportScope, format: ExportFormat, signal: AbortSignal) =>
    rpc<void>('admin_request_export', {
      p_task_id: query.p_task_id ?? null, p_user_id: query.p_user_id ?? null, p_scope: scope, p_format: format,
    }, signal),
}

export async function attachmentLinks(ids: string[], variant: 'preview' | 'original', signal: AbortSignal): Promise<AttachmentLinks> {
  signal.throwIfAborted()
  const { data: { session } } = await adminClient.auth.getSession()
  if (!session) throw new AdminError('session', 'Сессия истекла. Войдите снова.')
  const response = await fetch(`${base}/functions/v1/admin-attachment-links`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${session.access_token}`,
      apikey: anon,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ ids, variant }),
    signal,
  })
  if (response.status === 401) throw new AdminError('session', 'Сессия истекла. Войдите снова.')
  if (response.status === 403) throw new AdminError('access', 'Доступ менеджера отсутствует или отозван.')
  if (!response.ok) throw new AdminError('request', 'Не удалось получить ссылку на фотографию.')
  return response.json() as Promise<AttachmentLinks>
}
