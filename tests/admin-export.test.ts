// @vitest-environment node
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { csvCell, exportLimits, responsesCsv, runAdminExport, safeFilePart, originalPhoto } from '../src/services/admin/export'
import { adminApi, attachmentLinks } from '../src/services/admin/api'
import type { AdminMaterial } from '../src/types/admin'

vi.mock('../src/services/admin/api', () => ({
  adminApi: { page: vi.fn(), exportRequest: vi.fn() },
  AdminError: Error,
  attachmentLinks: vi.fn(),
}))

function material(index: number, overrides: Partial<AdminMaterial> = {}): AdminMaterial {
  return {
    id: 'material-' + String(index).padStart(4, '0'), user_id: 'participant-' + index,
    task_id: 3, slug: 'task-03', day: 4, title: 'Задание 3', available_date: '2026-12-04',
    full_name: 'Анна Иванова', email: 'test@example.test', submitted_at: '2026-12-04T12:00:00Z',
    completed_at: null, status: 'completed', review: 'completed', level: null, approved_at: null,
    approved_by: null, selected: false, auto_complete_at: null, answer: { text: '"Зима"\nЁлка' },
    attachments: [], ...overrides,
  }
}

beforeEach(() => vi.resetAllMocks())
afterEach(() => vi.unstubAllGlobals())

describe('manager exports', () => {
  it('writes Cyrillic with BOM and escapes multiline fields and formulas for Excel', () => {
    const csv = responsesCsv([material(1, { full_name: ' =1+1' })])
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).not.toContain('Отобрано')
    expect(csv).toContain('"\' =1+1"')
    expect(csv).toContain('"Ответ: ""Зима""\nЁлка"')
    for (const formula of ['+1', '-1', '@A1', '\tcmd', '\ncmd', '  =1', '\u200B＝2']) {
      expect(csvCell(formula)).toBe(`"'${formula}"`)
    }
  })
  it('requests subsequent export pages with the last UUID and keeps the applied filters', async () => {
    const rows = Array.from({ length: 51 }, (_, index) => material(index))
    vi.mocked(adminApi.page)
      .mockResolvedValueOnce({ rows: rows.slice(0, 50), total: 51 })
      .mockResolvedValueOnce({ rows: rows.slice(50), total: null })
    const output = vi.fn<(blob: Blob, name: string) => void>()
    const controller = new AbortController()
    await expect(runAdminExport({ p_task_id: 3, p_attachments: true }, 'filtered', 'csv', controller.signal, vi.fn(), output))
      .resolves.toEqual({ rows: 51, failures: 0 })
    expect(adminApi.page).toHaveBeenLastCalledWith({
      p_task_id: 3, p_attachments: true, p_limit: 50, p_export: true, p_after: rows[49]?.id,
    }, controller.signal)
    expect(await output.mock.calls[0]?.[0].text()).toContain('Анна Иванова')
    expect(output.mock.calls[0]?.[1]).toBe('advent-2026-task-04.csv')
  })
  it('preserves original bytes and reports missing files in a partial ZIP grouped by task', async () => {
    const photo = { id: 'present', name: '../../зима.jpg', mime: 'image/jpeg', size: 3 }
    const missing = { ...photo, id: 'missing' }
    vi.mocked(adminApi.page).mockResolvedValue({ rows: [
      material(1, { attachments: [photo] }),
      material(2, { attachments: [missing] }),
      material(3, { slug: 'task-12', day: 12, available_date: '2026-12-12' }),
    ], total: 3 })
    vi.mocked(attachmentLinks).mockResolvedValue({ links: { present: 'https://example.test/photo' }, missing: [missing.id], expiresIn: 120 })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(new Uint8Array([1, 37, 255]))))
    const output = vi.fn<(blob: Blob, name: string) => void>()
    const controller = new AbortController()
    await expect(runAdminExport({ p_user_id: 'user' }, 'participant', 'zip', controller.signal, vi.fn(), output))
      .resolves.toEqual({ rows: 3, failures: 1 })
    const archive = unzipSync(new Uint8Array(await output.mock.calls[0]![0].arrayBuffer()))
    expect(output.mock.calls[0]?.[1]).toBe('advent-participant-partial.zip')
    expect(Object.keys(archive)).toContain('advent-2026-task-12/responses.csv')
    expect(Object.keys(archive).filter(path => path.startsWith('advent-2026-task-04/Анна_Иванова_'))).toHaveLength(3)
    expect(Object.keys(archive).some(path => path.split('/').includes('..'))).toBe(false)
    expect(Object.entries(archive).find(([path]) => path.endsWith('.jpg'))?.[1]).toEqual(new Uint8Array([1, 37, 255]))
    expect(strFromU8(archive['errors.txt']!)).toContain('participant-2')
    expect(safeFilePart('con.txt', 'photo')).toBe('_con.txt')
  })
  it('enforces the file count limit and prevents download after cancellation', async () => {
    const attachments = Array.from({ length: exportLimits.files + 1 }, (_, index) => ({
      id: 'file-' + index, name: 'photo.jpg', mime: 'image/jpeg', size: null,
    }))
    const output = vi.fn()
    vi.mocked(adminApi.page).mockResolvedValue({ rows: [material(1, { attachments })], total: 1 })
    const controller = new AbortController()
    await expect(runAdminExport({ p_task_id: 3 }, 'task', 'zip', controller.signal, vi.fn(), output)).rejects.toThrow('лимит')
    expect(attachmentLinks).not.toHaveBeenCalled()
    const abort = new AbortController()
    vi.mocked(adminApi.page).mockImplementation(async () => {
      abort.abort()
      return { rows: [material(1)], total: 1 }
    })
    await expect(runAdminExport({ p_task_id: 3 }, 'task', 'csv', abort.signal, vi.fn(), output)).rejects.toMatchObject({ name: 'AbortError' })
    expect(output).not.toHaveBeenCalled()
  })

  it('counts received bytes even when the attachment sizes are unknown', async () => {
    const savedLimit = exportLimits.bytes
    exportLimits.bytes = 4
    try {
      vi.mocked(adminApi.page).mockResolvedValue({ rows: [material(1, { attachments: [
        { id: 'one', name: 'one.jpg', mime: 'image/jpeg', size: null },
        { id: 'two', name: 'two.jpg', mime: 'image/jpeg', size: null },
      ] })], total: 1 })
      vi.mocked(attachmentLinks).mockResolvedValue({
        links: { one: 'https://example.test/one', two: 'https://example.test/two' }, missing: [], expiresIn: 120,
      })
      vi.stubGlobal('fetch', vi.fn().mockImplementation(() => Promise.resolve(new Response(new Uint8Array([1, 2, 3])))))
      const output = vi.fn()
      await expect(runAdminExport({ p_task_id: 3 }, 'task', 'zip', new AbortController().signal, vi.fn(), output)).rejects.toThrow('лимит')
      expect(output).not.toHaveBeenCalled()
    } finally {
      exportLimits.bytes = savedLimit
    }
  })

  it('renews a signed URL when the first original download fails', async () => {
    vi.mocked(attachmentLinks).mockResolvedValueOnce({ links: { photo: 'https://example.test/expired' }, missing: [], expiresIn: 120 })
      .mockResolvedValueOnce({ links: { photo: 'https://example.test/fresh' }, missing: [], expiresIn: 120 })
    const fetcher = vi.fn().mockResolvedValueOnce(new Response(null, { status: 403 }))
      .mockResolvedValueOnce(new Response(new Uint8Array([9, 8, 7])))
    vi.stubGlobal('fetch', fetcher)
    const result = await originalPhoto('photo', new AbortController().signal)
    expect(new Uint8Array(await result.arrayBuffer())).toEqual(new Uint8Array([9, 8, 7]))
    expect(attachmentLinks).toHaveBeenCalledTimes(2)
  })
})
