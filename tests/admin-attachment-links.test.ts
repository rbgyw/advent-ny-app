// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { createAttachmentLinksHandler } from '../supabase/functions/admin-attachment-links/handler'

const id = '10000000-0000-4000-8000-000000000001'
const missing = '10000000-0000-4000-8000-000000000002'
const path = 'user/3/Фото 1.jpg'
const config: Record<string, string> = {
  SUPABASE_URL: 'https://supabase.example.test',
  SUPABASE_ANON_KEY: 'public-test-key',
  SUPABASE_SERVICE_ROLE_KEY: 'server-test-key',
}
const userHeaders = { authorization: 'Bearer caller-test-token', apikey: 'public-test-key' }
function request(payload: unknown, authorization = 'Bearer caller-test-token') {
  return new Request('https://edge.example.test', {
    method: 'POST', body: JSON.stringify(payload), headers: { authorization },
  })
}
function backend(status = 200) {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ id }))
    .mockResolvedValueOnce(Response.json([{ id, storage_path: path }], { status }))
    .mockResolvedValueOnce(Response.json({ signedURL: '/object/sign/task-attachments/file.jpg?token=fixture' }))
}
function handler(fetcher: typeof fetch) {
  return createAttachmentLinksHandler(name => config[name], fetcher)
}

describe('administrative attachment signing', () => {
  it('checks the live user and manifest before accessing the Storage signer', async () => {
    const fetcher = backend()
    const response = await handler(fetcher)(request({ ids: [id, missing], variant: 'original' }))
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(await response.json()).toEqual({
      links: { [id]: 'https://supabase.example.test/storage/v1/object/sign/task-attachments/file.jpg?token=fixture' },
      missing: [missing],
      expiresIn: 120,
    })
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual(userHeaders)
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({
      headers: userHeaders, body: JSON.stringify({ p_ids: [id, missing] }),
    })
    expect(fetcher.mock.calls[2]?.[0]).toBe(`https://supabase.example.test/storage/v1/object/sign/task-attachments/${path.split('/').map(encodeURIComponent).join('/')}`)
    expect(fetcher.mock.calls[2]?.[1]).toMatchObject({
      headers: { authorization: 'Bearer server-test-key' }, body: JSON.stringify({ expiresIn: 120 }),
    })
  })

  it('never signs on anonymous, invalid or revoked access', async () => {
    const fetcher = backend(403)
    await expect(handler(fetcher)(request({ ids: [id], variant: 'original' }, ''))).resolves.toMatchObject({ status: 401 })
    await expect(handler(fetcher)(request({ ids: [id], variant: 'original', storage_path: path }))).resolves.toMatchObject({ status: 400 })
    await expect(handler(fetcher)(request({ ids: ['invalid'], variant: 'preview' }))).resolves.toMatchObject({ status: 400 })
    expect(fetcher).toHaveBeenCalledTimes(0)
    await expect(handler(fetcher)(request({ ids: [id], variant: 'preview' }))).resolves.toMatchObject({ status: 403 })
    expect(fetcher).toHaveBeenCalledTimes(2)
  })

  it('requests the resize variant only for previews', async () => {
    const fetcher = backend()
    const response = await handler(fetcher)(request({ ids: [id, id], variant: 'preview' }))
    expect(await response.json()).toMatchObject({ links: {}, missing: [id] })
    expect(fetcher.mock.calls[1]?.[1]?.body).toBe(JSON.stringify({ p_ids: [id] }))
    expect(fetcher.mock.calls[2]?.[1]?.body).toBe(JSON.stringify({
      expiresIn: 120, transform: { width: 240, height: 160, resize: 'contain' },
    }))
  })
})
