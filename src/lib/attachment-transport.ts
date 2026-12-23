// Scope deadlines to attachment endpoints; leave unrelated REST, Auth and
// media requests untouched. No automatic replay of mutation requests.
const ATTACHMENT_RPCS = new Set([
  "reserve_task_attachment", "reserve_attachment_replacement",
  "confirm_task_attachment", "delete_task_attachment",
]);

export function withAttachmentDeadlines(supabaseUrl: string, fetcher: typeof fetch): typeof fetch {
  const root = new URL(supabaseUrl.replace(/\/?$/, "/"));
  return async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, root);
    const path = url.pathname;
    const rest = new URL("rest/v1/", root).pathname;
    const storage = new URL("storage/v1/object/", root).pathname;
    const isStorage = path.startsWith(storage) &&
      /^(?:(?:authenticated|public|sign)\/)?task-attachments(?:\/|$)/.test(path.slice(storage.length));
    const rpc = path.startsWith(rest + "rpc/") && ATTACHMENT_RPCS.has(path.slice((rest + "rpc/").length));
    if (url.origin !== root.origin || (!isStorage && !rpc && path !== rest + "attachments")) {
      return fetcher(input, init);
    }
    const upstream = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const controller = new AbortController();
    const abort = () => controller.abort(upstream?.reason);
    if (upstream?.aborted) abort();
    upstream?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException("Attachment request timed out", "TimeoutError")),
      isStorage ? 45_000 : 20_000);
    try {
      const response = await fetcher(input, { ...init, signal: controller.signal });
      // Include the body in the deadline, including an interrupted preview.
      const body = await response.arrayBuffer();
      return new Response([204, 205, 304].includes(response.status) ? null : body, {
        status: response.status, statusText: response.statusText, headers: response.headers,
      });
    } finally {
      clearTimeout(timer);
      upstream?.removeEventListener("abort", abort);
    }
  };
}
