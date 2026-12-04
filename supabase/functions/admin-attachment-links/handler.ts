const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const maxBatch = 30
const expiresIn = 120
const headers = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, x-client-info, content-type',
  'cache-control': 'no-store',
}

interface ManifestEntry { id: string; storage_path: string }

export function createAttachmentLinksHandler(env: (name: string) => string | undefined, backend = fetch) {
  const reply = (body: unknown, status = 200) => Response.json(body, { status, headers })
  return async (request: Request) => {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers })
    if (request.method !== 'POST') return reply({ error: 'method_not_allowed' }, 405)

    const authorization = request.headers.get('authorization')
    if (!authorization?.match(/^Bearer [^\s]+$/i)) return reply({ error: 'authentication_required' }, 401)

    const url = env('SUPABASE_URL')?.replace(/\/$/, '')
    const anon = env('SUPABASE_ANON_KEY')
    const service = env('SUPABASE_SERVICE_ROLE_KEY')
    if (!url || !anon || !service) return reply({ error: 'not_configured' }, 503)

    let ids: string[], variant: 'preview' | 'original'
    try {
      const body = await request.text()
      if (body.length > 2500) return reply({ error: 'invalid_parameters' }, 400)
      const input: unknown = JSON.parse(body)
      if (!input || typeof input !== 'object' || !('ids' in input) || !('variant' in input) || !Array.isArray(input.ids) ||
        input.ids.length === 0 || input.ids.length > maxBatch ||
        !input.ids.every((id: unknown) => typeof id === 'string' && uuid.test(id)) ||
        (input.variant !== 'preview' && input.variant !== 'original') ||
        Object.keys(input).some(key => key !== 'ids' && key !== 'variant')) {
        return reply({ error: 'invalid_parameters' }, 400)
      }
      ids = [...new Set<string>(input.ids.map((id: string) => id.toLowerCase()))]
      variant = input.variant
    } catch {
      return reply({ error: 'invalid_parameters' }, 400)
    }

    const userHeaders = { authorization, apikey: anon }
    try {
      const identity = await backend(`${url}/auth/v1/user`, { headers: userHeaders, signal: request.signal })
      if (!identity.ok) return reply({ error: 'authentication_required' }, identity.status >= 500 ? 502 : 401)
      const manifest = await backend(`${url}/rest/v1/rpc/admin_attachment_manifest`, {
        method: 'POST',
        headers: { ...userHeaders, 'content-type': 'application/json' },
        body: JSON.stringify({ p_ids: ids }),
        signal: request.signal,
      })
      if (!manifest.ok) {
        const denied = manifest.status === 401 || manifest.status === 403
        return reply({ error: denied ? 'access_denied' : 'manifest_unavailable' }, denied ? 403 : 502)
      }

      const entries: ManifestEntry[] = await manifest.json()
      const links: Record<string, string> = {}
      for (let start = 0; start < entries.length; start += 3) {
        await Promise.all(entries.slice(start, start + 3).map(async entry => {
          if (!ids.includes(entry.id) || typeof entry.storage_path !== 'string') return
          const parts = entry.storage_path.split('/')
          if (parts.some(part => !part || part === '.' || part === '..' || part.includes('\\'))) return
          const path = parts.map(encodeURIComponent).join('/')
          try {
            const signed = await backend(`${url}/storage/v1/object/sign/task-attachments/${path}`, {
              method: 'POST',
              headers: { authorization: `Bearer ${service}`, apikey: service, 'content-type': 'application/json' },
              body: JSON.stringify({
                expiresIn,
                ...(variant === 'preview' && { transform: { width: 240, height: 160, resize: 'contain' } }),
              }),
              signal: request.signal,
            })
            if (!signed.ok) return
            const { signedURL } = await signed.json() as { signedURL?: unknown }
            const prefix = variant === 'preview' ? '/render/image/sign/task-attachments/' : '/object/sign/task-attachments/'
            if (typeof signedURL === 'string' && signedURL.startsWith(prefix)) {
              links[entry.id] = `${url}/storage/v1${signedURL}`
            }
          } catch {
            // The rest of the batch remains available.
          }
        }))
      }
      return reply({ links, missing: ids.filter(id => !links[id]), expiresIn })
    } catch {
      return reply({ error: 'attachments_unavailable' }, 502)
    }
  }
}
