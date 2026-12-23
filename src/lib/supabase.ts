import { createClient } from '@supabase/supabase-js'
import { createAuthFetch } from './auth-transport'
import { createAuthStorage } from './auth-storage'
import { withAttachmentDeadlines } from './attachment-transport'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!supabaseUrl || !supabaseAnonKey) {
  throw new Error('Supabase environment variables are missing')
}

export const supabase = createClient(
  supabaseUrl,
  supabaseAnonKey,
  { auth: { storage: createAuthStorage() }, global: { fetch: withAttachmentDeadlines(supabaseUrl, createAuthFetch(supabaseUrl)) } }
)