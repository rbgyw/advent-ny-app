import { createAttachmentLinksHandler } from './handler.ts'

Deno.serve(createAttachmentLinksHandler(name => Deno.env.get(name)))
