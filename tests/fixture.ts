import type { Page } from '@playwright/test';
export const userId = '00000000-0000-4000-8000-000000000001';
export function taskIdAtPosition(position: number): number {
  return position === 3 ? 4 : position === 4 ? 3 : position === 10 ? 15 : position === 15 ? 10 : position;
}
export async function mockBackend(page: Page, options: { lockedAfter?: number; genericTasks?: boolean; failCalendar?: boolean; failSave?: boolean; delay?: number; completed?: boolean; authenticated?: boolean; dateAtPosition?: (position: number) => string; hiddenTasks?: ReadonlySet<number>; realCollections?: boolean } = {}) {
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if ((url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '127.0.0.1') return route.abort();
    return route.continue();
  });
  if (!options.realCollections) await page.route('**/collections/memories.json', route => route.fulfill({ json: [{ entries: [{ name: 'Тестовый автор', text: 'Тестовое воспоминание' }] }] }));
  const calls: string[] = [];
  const responses: Record<number, Record<string, unknown>> = {};
  const completed = new Set<number>(options.completed ? Array.from({ length: 25 }, (_, i) => i + 1) : []);
  const user = { id: userId, email: 'audit@geropharm.com', aud: 'authenticated', role: 'authenticated', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  if (options.authenticated !== false) await page.addInitScript(({ user }) => {
    if (sessionStorage.getItem('audit-session-seeded')) return;
    sessionStorage.setItem('audit-session-seeded', 'true');
    localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: 'local-audit-token', refresh_token: 'local-refresh-token', expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600, token_type: 'bearer', user }));
  }, { user });
  const taskRow = (id: number) => ({ id, slug: options.genericTasks && [7, 9, 10, 15, 16, 17, 18, 19, 20, 22, 23, 24].includes(id) ? `custom-task-${id}` : `task-${String(id).padStart(2, '0')}`, title: `Задание ${id}`, description: `Описание задания ${id}`, is_active: true, config: {} });
  const responseRow = (id: number) => ({ id: `response-${id}`, user_id: user.id, task_id: id, response: responses[id] });
  await page.route('http://127.0.0.1:54321/**', async route => {
    const request = route.request(), path = new URL(request.url()).pathname;
    calls.push(path);
    const params = new URL(request.url()).searchParams;
    const select = params.get("select") ?? "";
    if (options.delay) await new Promise(resolve => setTimeout(resolve, options.delay));
    if (options.failSave && path.endsWith('/save_task_progress')) { await route.fulfill({ status: 503, json: { message: 'Сохранение недоступно' } }); return; }
    if (options.failCalendar && path.endsWith('/user_tasks')) {
      await route.fulfill({ status: 400, json: { message: 'Сеть недоступна' } }); return;
    }
    let data: unknown = null;
    if (path.endsWith('/user')) data = user;
    else if (path.endsWith('/is_admin')) data = false;
    else if (path.endsWith('/user_tasks')) data = Array.from({ length: 25 }, (_, i) => {
      const position = i + 1;
      const taskId = taskIdAtPosition(position);
      const task = options.hiddenTasks?.has(taskId) ? null : taskRow(taskId);
      return {
        ...(select.includes('summary:tasks') ? { summary: task ? { id: task.id, slug: task.slug, is_active: task.is_active,
          review: responses[taskId] ? [{ submitted_for_review: responses[taskId].submitted_for_review }] : [] } : null } : {}),
        ...(select.includes('task:tasks') ? { task: task ? { ...task, saved: responses[taskId] ? [responseRow(taskId)] : [] } : null } : {}),
        id: `assignment-${taskId}`, user_id: user.id, task_id: taskId, position,
        available_date: options.lockedAfter !== undefined && position > options.lockedAfter ? '2026-12-25' : (options.dateAtPosition?.(position) ?? '2026-11-01'),
        status: completed.has(taskId) ? 'completed' : responses[taskId] ? 'in_progress' : 'not_started',
        completed_at: completed.has(taskId) ? '2026-11-01T00:00:00Z' : null,
      };
    });
    else if (path.endsWith('/tasks')) data = Array.from({ length: 25 }, (_, i) => taskRow(i + 1)).filter(task => !options.hiddenTasks?.has(task.id));
    else if (path.endsWith('/task_responses')) data = Object.keys(responses).map(id => responseRow(Number(id)));
    else if (path.endsWith('/save_task_progress')) {
      const body = request.postDataJSON(); responses[body.p_task_id] = body.p_response;
      if (body.p_complete) completed.add(body.p_task_id);
      data = { task_id: body.p_task_id, status: body.p_complete ? 'completed' : 'in_progress', completed_at: body.p_complete ? new Date().toISOString() : null, response: body.p_response };
    } else if (path.endsWith('/claim_tarot_card')) {
      const body = request.postDataJSON(); completed.add(body.p_task_id); responses[body.p_task_id] = { card_id: body.p_card_id }; data = { card_id: body.p_card_id };
    } else if (path.endsWith('/get_advent_video_state')) data = { votes: [], ranking: [], total_videos: 0, complete: completed.has(22) };
    else if (path.endsWith('/attachments') || path.endsWith('/guiding_star_results')) data = [];
    const taskFilter = new URL(request.url()).searchParams.get('task_id');
    if (taskFilter && Array.isArray(data)) {
      const ids = taskFilter.startsWith('in.(') ? taskFilter.slice(4, -1).split(',').map(Number) : [Number(taskFilter.slice(3))];
      data = data.filter(item => ids.includes(item.task_id));
    }
    if (request.headers()['accept']?.includes('application/vnd.pgrst.object+json') && Array.isArray(data)) data = data[0] ?? null;
    await route.fulfill({ status: 200, json: data, headers: { 'access-control-allow-origin': '*' } });
  });
  return { calls, completed, responses, options, user };
}
