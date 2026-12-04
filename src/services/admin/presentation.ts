import { isSportLevel, sportLevels } from '../../content/sport-task'
import { calendarWindowTitles } from '../../utils/calendar'
import type { AdminMaterial, AdminTask, Review } from '../../types/admin'

const timestamp = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow', dateStyle: 'short', timeStyle: 'short',
})
export const reviewNames: Record<Review, string> = {
  received: 'Материал получен',
  auto_pending: 'Ожидает автоматического зачёта',
  auto_due: 'Ожидает автоматического зачёта',
  manual_pending: 'Ожидает ручной модерации',
  approved: 'Одобрено',
  completed: 'Выполнено',
  photo_pending: 'Фото на проверке',
}

export function taskName(task: Pick<AdminTask, 'title' | 'day'>) {
  return /^Задание \d+$/.test(task.title) ? (calendarWindowTitles[task.day - 1] ?? task.title) : task.title
}

export function timeLabel(value: string | null) {
  return value ? timestamp.format(new Date(value)) : '—'
}

export function levelLabel(value: unknown) {
  return isSportLevel(value) ? sportLevels[value].title : ''
}

const fieldNames: Readonly<Record<string, string>> = {
  text: 'Ответ',
  author: 'От кого',
  title: 'Название фильма',
  reason: 'Рекомендация',
  team_pose: 'Командная поза',
  reference_id: 'Исходное фото',
}

export function materialText(material: AdminMaterial): string {
  return Object.entries(fieldNames).flatMap(([key, label]) => {
    const value = material.answer[key]
    return typeof value === 'string' && value.trim() ? [`${label}: ${value}`] : []
  }).join('\n')
}

export function completionLabel(material: AdminMaterial) {
  return material.status === 'completed' ? 'Выполнено' : 'Не завершено'
}
