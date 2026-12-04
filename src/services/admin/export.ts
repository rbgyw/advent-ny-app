import { Zip, ZipPassThrough, strToU8 } from 'fflate'
import type { AdminMaterial, AdminQuery, ExportFormat, ExportScope } from '../../types/admin'
import { AdminError, adminApi, attachmentLinks } from './api'
import { completionLabel, levelLabel, materialText, reviewNames, taskName, timeLabel } from './presentation'

export const exportLimits = {
  rows: 2000,
  files: 100,
  bytes: 100 * 1024 * 1024,
  textBytes: 20 * 1024 * 1024,
  fileBytes: 5 * 1024 * 1024,
  concurrent: 3,
}

const csvHeader = [
  'ФИО', 'Email', 'Дата задания', 'Задание', 'Отправлено (МСК)', 'Текст ответа',
  'Уровень', 'Выполнение', 'Модерация', 'Одобрено (МСК)', 'Одобрил',
  'Отобрано', 'Вложения', 'Имена файлов',
]

export function csvCell(value: string | number) {
  const text = String(value)
  const protectedText = /^[\s\u200B-\u200F\uFEFF]*[=+\-@＝＋－＠]/u.test(text) || /^[\t\r\n]/.test(text)
    ? `'${text}` : text
  return `"${protectedText.replaceAll('"', '""')}"`
}

export function responsesCsv(rows: AdminMaterial[]) {
  const lines = rows.map(row => [
    row.full_name, row.email, row.available_date, taskName(row), timeLabel(row.submitted_at), materialText(row),
    levelLabel(row.level), completionLabel(row), reviewNames[row.review], row.approved_at ? timeLabel(row.approved_at) : '',
    row.approved_by ?? '', row.selected ? 'Да' : 'Нет', row.attachments.length,
    row.attachments.map(file => file.name).join(', '),
  ])
  return '\uFEFF' + [csvHeader, ...lines].map(line => line.map(csvCell).join(';')).join('\r\n') + '\r\n'
}

export function safeFilePart(name: string, fallback: string) {
  const cleaned = name.normalize('NFC')
    .replace(/[\x00-\x1f\x7f/\\:*?"<>|\u202a-\u202e\u2066-\u2069]/gu, '_')
    .trim().replace(/^\.+|[. ]+$/g, '').replace(/\s+/g, '_')
  const windowsReserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i
  return windowsReserved.test(cleaned) ? `_${cleaned.slice(0, 79)}` : cleaned.slice(0, 80) || fallback
}

class ExportLimit extends Error {}
const limitMessage = 'Выборка превышает лимит выгрузки. Сузьте фильтры или выгрузите материалы частями.'
const zipRoot = (row: Pick<AdminMaterial, 'available_date' | 'day'>) =>
  `advent-${row.available_date.slice(0, 4)}-task-${String(row.day).padStart(2, '0')}`

async function collect(query: AdminQuery, signal: AbortSignal, progress: (message: string) => void) {
  const rows: AdminMaterial[] = []
  let after: string | undefined
  let textBytes = 0
  for (;;) {
    const result = await adminApi.page({ ...query, p_limit: 50, p_export: true, p_after: after }, signal)
    if ((result.total ?? 0) > exportLimits.rows || rows.length + result.rows.length > exportLimits.rows) {
      throw new ExportLimit(limitMessage)
    }
    for (const row of result.rows) {
      textBytes += strToU8(materialText(row)).byteLength
      if (textBytes > exportLimits.textBytes) throw new ExportLimit(limitMessage)
      rows.push(row)
    }
    progress(`Получено материалов: ${rows.length}`)
    after = result.rows.at(-1)?.id
    if (result.rows.length < 50 || !after) return rows
  }
}

async function readPhoto(url: string, limit: number, signal: AbortSignal): Promise<Uint8Array> {
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer', cache: 'no-store' })
  if (!response.ok || !response.body) throw new Error('Фотография недоступна')
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > limit) throw new ExportLimit(limitMessage)
      chunks.push(chunk.value)
    }
  } catch (error) {
    void reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
  if (!size) throw new Error('Пустой файл')
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return bytes
}

export async function originalPhoto(id: string, signal: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await attachmentLinks([id], 'original', signal)
    const url = response.links[id]
    if (!url) break
    try {
      const bytes = await readPhoto(url, exportLimits.fileBytes, signal)
      return new Blob([new Uint8Array(bytes)])
    } catch (error) {
      signal.throwIfAborted()
      if (attempt || error instanceof ExportLimit) throw error
    }
  }
  throw new Error('Файл фотографии недоступен.')
}

export function saveDownload(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  document.body.append(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export async function runAdminExport(
  query: AdminQuery,
  scope: ExportScope,
  format: ExportFormat,
  signal: AbortSignal,
  progress: (message: string) => void,
  download = saveDownload,
) {
  await adminApi.exportRequest(query, scope, format, signal)
  const rows = await collect(query, signal, progress)
  signal.throwIfAborted()
  if (!rows.length) throw new Error('В выборке нет материалов.')
  const first = rows[0]!
  const name = scope === 'participant' ? 'advent-participant' : zipRoot(first)
  if (format === 'csv') {
    download(new Blob([responsesCsv(rows)], { type: 'text/csv;charset=utf-8' }), `${name}.csv`)
    return { rows: rows.length, failures: 0 }
  }

  const folder = (row: AdminMaterial) =>
    `${zipRoot(row)}/${safeFilePart(row.full_name, 'Участник')}_${row.user_id}`
  const jobs = rows.flatMap(row => row.attachments.map((file, index) => ({
    file, path: `${folder(row)}/${String(index + 1).padStart(2, '0')}_${safeFilePart(file.name, 'photo')}`,
  })))
  const knownBytes = jobs.reduce((sum, job) => sum + (job.file.size ?? 0), 0)
  if (jobs.length > exportLimits.files || knownBytes > exportLimits.bytes ||
    jobs.some(job => (job.file.size ?? 0) > exportLimits.fileBytes)) throw new ExportLimit(limitMessage)

  const blobs: BlobPart[] = []
  let archiveError: Error | null = null
  const zip = new Zip((error, data) => {
    if (error) archiveError = error
    else blobs.push(new Uint8Array(data))
  })
  function add(path: string, data: Uint8Array) {
    const file = new ZipPassThrough(path)
    zip.add(file)
    file.push(data, true)
  }

  const failures: string[] = []
  let actualBytes = 0
  try {
    for (const day of new Set(rows.map(row => row.day))) {
      const taskRows = rows.filter(row => row.day === day)
      add(`${zipRoot(taskRows[0]!)}/responses.csv`, strToU8(responsesCsv(taskRows)))
    }
    for (const row of rows) add(`${folder(row)}/response.txt`, strToU8(materialText(row)))

    for (let start = 0; start < jobs.length; start += exportLimits.concurrent) {
      signal.throwIfAborted()
      const batch = jobs.slice(start, start + exportLimits.concurrent)
      const ids = batch.map(job => job.file.id)
      let links: Record<string, string>
      try {
        links = (await attachmentLinks(ids, 'original', signal)).links
      } catch (error) {
        signal.throwIfAborted()
        if (error instanceof AdminError && error.kind !== 'request') throw error
        links = {}
      }

      const results = await Promise.allSettled(batch.map(async job => {
        const url = links[job.file.id]
        if (!url) throw new Error('Файл недоступен')
        return readPhoto(url, Math.min(exportLimits.fileBytes, exportLimits.bytes - actualBytes), signal)
      }))
      signal.throwIfAborted()
      for (const [index, result] of results.entries()) {
        const job = batch[index]!
        if (result.status === 'rejected') {
          if (result.reason instanceof ExportLimit) throw result.reason
          failures.push(job.path)
          continue
        }
        actualBytes += result.value.byteLength
        if (actualBytes > exportLimits.bytes) throw new ExportLimit(limitMessage)
        add(job.path, result.value)
      }
      progress(`Обработано фотографий: ${Math.min(start + batch.length, jobs.length)} из ${jobs.length}`)
    }
    if (failures.length) add('errors.txt', strToU8(
      `Не удалось скачать следующие фотографии (${failures.length}):\n\n${failures.join('\n')}\n`,
    ))
    signal.throwIfAborted()
    zip.end()
    if (archiveError) throw archiveError
    download(new Blob(blobs, { type: 'application/zip' }), `${name}${failures.length ? '-partial' : ''}.zip`)
    return { rows: rows.length, failures: failures.length }
  } finally {
    zip.terminate()
  }
}
