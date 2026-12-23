import { afterEach, expect, it, vi } from 'vitest';
import { withAttachmentDeadlines } from '../src/lib/attachment-transport';

afterEach(() => vi.useRealTimers());
it('bounds a stalled attachment response body without replaying the mutation', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array([123]));
      init?.signal?.addEventListener('abort', () => controller.error(new DOMException('Aborted', 'AbortError')));
    },
  })));
  const fetch = withAttachmentDeadlines('https://api.example', fetcher);
  const result = expect(fetch('https://api.example/rest/v1/rpc/reserve_task_attachment', { method: 'POST' })).rejects.toMatchObject({ name: 'AbortError' });
  await vi.advanceTimersByTimeAsync(20_000);
  await result;
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('does not intercept unrelated API calls or external URLs', async () => {
  const response = new Response('{}');
  const fetcher = vi.fn(async () => response);
  const fetch = withAttachmentDeadlines('https://api.example', fetcher);
  await expect(fetch('https://api.example/rest/v1/user_tasks')).resolves.toBe(response);
  await expect(fetch('https://other.example/storage/v1/object/task-attachments/a')).resolves.toBe(response);
});
