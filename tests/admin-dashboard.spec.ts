import { expect, test, type Page } from '@playwright/test'
import type { AdminMaterial, AdminTask } from '../src/types/admin'

const managerId = 'd0000000-0000-4000-8000-000000000001'
const participantId = 'd0000000-0000-4000-8000-000000000002'
const photoId = 'd0000000-0000-4000-8000-000000000003'
const secondPhotoId = 'd0000000-0000-4000-8000-000000000005'
const materialId = 'd0000000-0000-4000-8000-000000000004'
const email = 'manager@example.test'
const tasks: AdminTask[] = [
  { id: 3, slug: 'task-03', day: 4, title: 'Задание 3', mandatory: false },
  { id: 7, slug: 'task-07', day: 7, title: 'Задание 7', mandatory: true },
  { id: 12, slug: 'task-12', day: 12, title: 'Задание 12', mandatory: false },
  { id: 17, slug: 'task-17', day: 17, title: 'Задание 17', mandatory: true },
]
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADElEQVR42mNg+M/wHwAEAQH/89rO2QAAAABJRU5ErkJggg==', 'base64')
const session = {
  access_token: 'test-manager-token', refresh_token: 'test-refresh-token', token_type: 'bearer',
  expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600,
  user: { id: managerId, email, aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01' },
}
const cors = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
}

async function mockManager(page: Page, options: {
  seeded?: boolean
  permitted?: boolean
  blockPhotoApproval?: boolean
} = {}) {
  let allowed = options.permitted ?? true
  let approved = false
  const queries: Record<string, unknown>[] = []
  let approvals = 0
  const signed: { variant: string; ids: string[] }[] = []

  if (options.seeded) await page.addInitScript(value => {
    if (!sessionStorage.getItem('manager-test-seeded')) {
      sessionStorage.setItem('manager-test-seeded', '1')
      localStorage.setItem('advent-manager-auth', JSON.stringify(value))
    }
  }, session)
  await page.route('**/*', route => {
    const url = new URL(route.request().url())
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort()
  })

  function material(task: AdminTask): AdminMaterial {
    return {
      id: materialId, user_id: participantId, task_id: task.id, slug: task.slug, day: task.day, title: task.title,
      available_date: '2026-12-07', submitted_at: '2026-12-07T10:00:00Z',
      answer: task.id === 7 ? { team_pose: '01', text: '<b>Готово</b>' } : { title: 'Ёлки', reason: 'Рекомендую' },
      level: task.id === 7 ? 'team' : null, full_name: 'Анна Иванова', email: 'anna@example.test',
      status: approved || task.id !== 7 ? 'completed' : 'in_progress', completed_at: null,
      review: task.id !== 7 ? 'completed' : approved ? 'approved' : 'manual_pending',
      approved_at: approved ? '2026-12-07T11:00:00Z' : null,
      approved_by: approved ? email : null, auto_complete_at: null,
      attachments: task.id === 7 ? [
        { id: photoId, name: 'Фото.png', mime: 'image/png', size: image.length },
        { id: secondPhotoId, name: 'Второе фото.png', mime: 'image/png', size: image.length },
      ] : [],
    }
  }
  await page.route('http://127.0.0.1:54321/**', async route => {
    const request = route.request()
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors })
    const path = new URL(request.url()).pathname.split('/').at(-1)
    if (path === 'photo.png') return route.fulfill({ body: image, contentType: 'image/png', headers: cors })
    if (path === 'token') return route.fulfill({ json: session, headers: cors })
    if (path === 'logout') return route.fulfill({ status: 204, headers: cors })
    if (!allowed) return route.fulfill({ status: 403, json: { code: '42501', message: 'denied' }, headers: cors })
    let data: unknown = {}
    const body = request.postData() ? request.postDataJSON() : {}
    if (path === 'admin_session') data = { id: managerId, email, role: 'manager' }
    if (path === 'admin_list_tasks') data = tasks
    if (path === 'admin_task_stats') data = {
      submitted: 4, completed: 2 + Number(approved), attachments: 2,
      basic: 1, advanced: 2, team: 1, auto_pending: 0, auto_due: 1, manual_pending: Number(!approved), approved: Number(approved),
    }
    if (path === 'admin_material_page') {
      queries.push(body)
      const task = tasks.find(entry => entry.id === body.p_task_id) ?? tasks[1]!
      const found = !body.p_name || 'анна иванова'.includes(body.p_name.toLowerCase())
      data = {
        rows: found ? [material(task)] : [],
        total: found ? (body.p_user_id || body.p_export ? 1 : 61) : 0,
      }
    }
    if (path === 'admin_attachment_links' || path === 'admin-attachment-links') {
      signed.push(body)
      const missing = body.variant === 'preview' ? body.ids.filter((id: string) => id === secondPhotoId) : []
      const links = Object.fromEntries(body.ids
        .filter((id: string) => !missing.includes(id))
        .map((id: string) => [id, 'http://127.0.0.1:54321/signed/photo.png']))
      data = { links, missing, expiresIn: 120 }
    }
    if (path === 'admin_approve_team') {
      if (options.blockPhotoApproval) {
        return route.fulfill({
          status: 403,
          json: { code: '42501', message: 'Задание с фотографией ожидает проверки.' },
          headers: cors,
        })
      }
      approvals++
      approved = true
      data = { approved_at: '2026-12-07T11:00:00Z', already_approved: false }
    }
    if (path === 'admin_task_log') data = approved ? [{
      id: 1, action: 'approve_team', material_id: materialId, happened_at: '2026-12-07T11:00:00Z',
      result: 'applied', actor: email, metadata: {},
    }] : []
    return route.fulfill({ json: data, headers: cors })
  })
  return { queries, approvals: () => approvals, signed, revoke: () => { allowed = false } }
}

test('admin navigation rejects anonymous and participant sessions', async ({ page }) => {
  await mockManager(page, { permitted: false })
  await page.goto('/admin')
  await expect(page).toHaveURL(/\/admin\/login/)
  await page.evaluate(value => localStorage.setItem('advent-manager-auth', JSON.stringify(value)), session)
  await page.goto('/admin')
  await expect(page.getByRole('alert')).toContainText('Доступ менеджера отсутствует')
  await expect(page.getByRole('table')).toHaveCount(0)
})

test('manager signs in, filters, previews an original, selects and moderates a team material', async ({ page }) => {
  const backend = await mockManager(page)
  await page.goto('/admin/login')
  await page.getByLabel('Email').fill(email)
  await page.getByLabel('Пароль').fill('local-fixture-password')
  await page.getByRole('button', { name: 'Войти', exact: true }).click()
  await expect(page).toHaveURL(/\/admin$/)
  await page.getByRole('button', { name: /7 декабря.*Спорт/ }).click()
  await expect(page.getByText('Ожидает ручной модерации', { exact: true }).last()).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Просмотр' })).toBeVisible()
  await expect(page.getByRole('columnheader', { name: 'Для публикации' })).toHaveCount(0)
  await expect(page.getByRole('cell', { name: '2', exact: true })).toBeVisible()
  await expect(page.getByRole('table').getByRole('button', { name: /Открыть фото/ })).toHaveCount(0)
  const completed = page.locator('dt', { hasText: /^Зачтено$/ }).locator('..').locator('dd')
  await expect(completed).toHaveText('2')
  await expect(page.getByText('Срок автозачёта наступил')).toHaveCount(0)
  expect(backend.signed).toHaveLength(0)
  await page.getByRole('button', { name: 'Далее' }).click()
  await expect.poll(() => backend.queries.at(-1)?.p_offset).toBe(30)
  await page.getByLabel('ФИО', { exact: true }).fill('Анна')
  await expect.poll(() => backend.queries.at(-1)?.p_name).toBe('Анна')
  await expect.poll(() => backend.queries.at(-1)?.p_offset).toBe(0)
  await page.getByRole('button', { name: 'Ответ', exact: true }).click()
  const answer = page.getByRole('dialog', { name: 'Ответ участника' })
  await expect(answer.getByText('<b>Готово</b>', { exact: false })).toBeVisible()
  const thumbnails = answer.locator('.manager-thumbnail img')
  await expect(thumbnails).toHaveCount(2)
  await expect.poll(async () => thumbnails.evaluateAll(nodes => nodes.every(node => (node as HTMLImageElement).naturalWidth > 0))).toBe(true)
  expect(backend.signed.filter(request => request.variant === 'preview').flatMap(request => request.ids).sort())
    .toEqual([photoId, secondPhotoId])
  expect(backend.signed.filter(request => request.variant === 'original'))
    .toEqual([{ ids: [secondPhotoId], variant: 'original' }])

  await answer.getByRole('button', { name: 'Открыть фото Фото.png', exact: true }).click()
  await expect(page.getByRole('link', { name: 'Скачать оригинал' })).toBeVisible()
  expect(backend.signed.at(-1)).toEqual({ ids: [photoId], variant: 'original' })
  await page.getByRole('dialog', { name: 'Фото.png' }).getByRole('button', { name: 'Закрыть' }).click()
  await answer.getByRole('button', { name: 'Закрыть' }).click()

  await page.getByRole('checkbox', { name: 'Выбрать материал Анна Иванова' }).check()
  await expect(page.getByLabel('Выгрузить', { exact: true })).toHaveValue('selected')
  await page.getByRole('button', { name: 'Одобрить', exact: true }).click()
  expect(backend.approvals()).toBe(0)
  await page.getByRole('button', { name: 'Подтвердить одобрение' }).click()
  await expect(page.getByText('Работа одобрена. Прогресс участника обновлён.')).toBeVisible()
  expect(backend.approvals()).toBe(1)
  await expect(completed).toHaveText('3')
  await page.getByRole('button', { name: 'Журнал действий по заданию' }).click()
  await expect(page.getByText(/одобрил командную работу/)).toBeVisible()

  const downloadEvent = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить', exact: true }).click()
  expect((await downloadEvent).suggestedFilename()).toBe('advent-2026-task-07.csv')
  expect(backend.queries.at(-1)?.p_ids).toEqual([materialId])

  await page.getByLabel('Формат').selectOption('zip')
  const zipDownload = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Выгрузить', exact: true }).click()
  expect((await zipDownload).suggestedFilename()).toBe('advent-2026-task-07.zip')

  await page.reload()
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('button', { name: 'Обновить' })).toBeVisible()
  backend.revoke()
  await page.getByRole('button', { name: 'Обновить' }).click()
  await expect(page).toHaveURL(/\/admin\/login/)
  await expect(page.getByRole('alert')).toContainText('Доступ менеджера отсутствует')
})

test('a photo review guard error keeps the manager in the cabinet', async ({ page }) => {
  await mockManager(page, { seeded: true, blockPhotoApproval: true })
  await page.goto('/admin')
  await page.getByRole('button', { name: /7 декабря.*Спорт/ }).click()
  await page.getByRole('button', { name: 'Одобрить', exact: true }).click()
  await page.getByRole('button', { name: 'Подтвердить одобрение' }).click()

  await expect(page.getByRole('alert')).toContainText('Задание с фотографией ожидает проверки.')
  await expect(page).toHaveURL(/\/admin$/)
  await expect(page.getByRole('button', { name: 'Одобрить', exact: true })).toBeEnabled()
})
