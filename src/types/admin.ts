import type { SportLevel } from '../content/sport-task'

export interface AdminIdentity {
  id: string
  email: string
  role: 'admin' | 'manager'
}

export interface AdminTask {
  id: number
  slug: 'task-03' | 'task-07' | 'task-12' | 'task-17'
  title: string
  day: number
  mandatory: boolean
}

export type Review = 'received' | 'auto_pending' | 'auto_due' | 'manual_pending' | 'approved' | 'completed' | 'photo_pending'

export interface AdminAttachment {
  id: string
  name: string
  mime: string
  size: number | null
}

export interface AdminMaterial {
  id: string
  user_id: string
  task_id: number
  slug: AdminTask['slug']
  day: number
  title: string
  available_date: string
  status: string
  submitted_at: string
  completed_at: string | null
  answer: Record<string, unknown>
  level: SportLevel | null
  full_name: string
  email: string
  selected: boolean
  approved_at: string | null
  approved_by: string | null
  auto_complete_at: string | null
  review: Review
  attachments: AdminAttachment[]
}

export type AdminStats = Record<'submitted' | 'completed' | 'attachments' | 'selected' |
  'basic' | 'advanced' | 'team' | 'auto_pending' | 'auto_due' | 'manual_pending' | 'approved', number>

export interface AdminFilters {
  p_name?: string
  p_email?: string
  p_from?: string | null
  p_to?: string | null
  p_status?: 'completed' | 'incomplete' | null
  p_attachments?: boolean | null
  p_selected?: boolean | null
  p_level?: SportLevel | null
  p_review?: Review | null
}

export interface AdminQuery extends AdminFilters {
  p_task_id?: number
  p_user_id?: string
  p_ids?: string[]
  p_limit?: 30 | 50
  p_offset?: number
  p_export?: boolean
  p_after?: string
}

export interface AdminMaterialPage { rows: AdminMaterial[]; total: number | null }
export interface AttachmentLinks { links: Record<string, string>; missing: string[]; expiresIn: number }

export interface AdminLog {
  id: number
  action: 'approve_team' | 'select_material' | 'request_export'
  material_id: string | null
  happened_at: string
  result: 'applied' | 'authorized'
  actor: string | null
  metadata: { selected?: boolean; scope?: ExportScope; format?: ExportFormat }
}

export type ExportScope = 'task' | 'filtered' | 'selected' | 'participant'
export type ExportFormat = 'csv' | 'zip'
