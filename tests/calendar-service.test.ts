import { beforeEach, describe, expect, it, vi } from 'vitest';
import { calendarService } from '../src/services/calendar.service';
import { supabase } from '../src/lib/supabase';
import { savedAssignment } from './fixtures';

vi.mock('../src/lib/supabase', () => ({ supabase: { rpc: vi.fn(), from: vi.fn() } }));

beforeEach(() => {
  vi.mocked(supabase.rpc).mockReset();
  vi.mocked(supabase.from).mockReset();
});

describe('calendar service', () => {
  it('reads lightweight assignments without full tasks or answers and fetches details on demand', async () => {
    const { task, response, ...userTask } = savedAssignment(0);
    const queries: unknown[][] = [];
    vi.mocked(supabase.rpc).mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: null, error: null }) } as never);
    const makeQuery = (data: unknown) => ({
      select: vi.fn((value) => { queries.push(['select', value]); return query; }),
      eq: vi.fn((...args) => { queries.push(['eq', ...args]); return query; }),
      in: vi.fn((...args) => { queries.push(['in', ...args]); return query; }),
      order: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockReturnThis(),
      retry: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve),
    });
    let query = makeQuery([{ ...userTask, summary: { id: task!.id, slug: task!.slug, is_active: true, review: [] } }]);
    vi.mocked(supabase.from).mockImplementation(() => query as never);
    expect(await calendarService.getUserCalendar('user-1')).toEqual([{ ...userTask, taskAvailable: true, reviewPending: false, detailsLoaded: false, task: null, response: null }]);
    expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('prepare_advent_calendar');
    expect(supabase.from).toHaveBeenCalledExactlyOnceWith('user_tasks');
    expect(queries).toContainEqual(['eq', 'summary.review.user_id', 'user-1']);
    expect(queries[0]?.[1]).not.toContain('config');
    query = makeQuery([{ ...userTask, task: { ...task, saved: [response] } }]);
    expect(await calendarService.getTaskDetails('user-1', [25], new AbortController().signal)).toEqual([{ ...savedAssignment(0), taskAvailable: true, detailsLoaded: true }]);
    expect(queries).toContainEqual(['in', 'task_id', [25]]);
    expect(queries).toContainEqual(['eq', 'task.saved.user_id', 'user-1']);
  });

  it.each([
    { statuses: [0, 503, 200], expected: 3 },
    { statuses: [504, 504, 504], expected: 3 },
    { statuses: [403], expected: 1 },
  ])('limits retry attempts for read statuses $statuses', async ({ statuses, expected }) => {
    vi.useFakeTimers();
    const from = vi.mocked(supabase.from);
    for (const status of statuses) {
      from.mockReturnValueOnce({
        select: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        abortSignal: vi.fn().mockReturnThis(),
        retry: vi.fn().mockResolvedValue({
          data: status === 200 ? [] : null,
          error: status === 200 ? null : { message: 'TypeError: Failed to fetch' },
          status,
        }),
      } as never);
    }

    const read = calendarService.getUserCalendar('user-1', { initialize: false });
    const check = statuses.includes(200)
      ? expect(read).resolves.toEqual([])
      : expect(read).rejects.toMatchObject({ message: 'TypeError: Failed to fetch' });
    await vi.runAllTimersAsync();
    await check;
    expect(from).toHaveBeenCalledTimes(expected);
    expect(supabase.rpc).not.toHaveBeenCalled();
  });

  it('cancels the retry backoff when the calendar request is aborted', async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const from = vi.mocked(supabase.from);
    from.mockReturnValue({
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      abortSignal: vi.fn().mockReturnThis(),
      retry: vi.fn().mockResolvedValue({ data: null, error: { message: 'Unavailable' }, status: 503 }),
    } as never);

    const read = calendarService.getUserCalendar('user-1', { initialize: false, signal: controller.signal });
    const check = expect(read).rejects.toMatchObject({ name: 'AbortError' });
    await vi.advanceTimersByTimeAsync(0);
    controller.abort();
    await check;
    await vi.runAllTimersAsync();
    expect(from).toHaveBeenCalledTimes(1);
  });

  it('uses the display position when refreshing a saved assignment', async () => {
    const { task: _task, response, ...userTask } = savedAssignment(0);
    const baseAssignment = { ...userTask, task_id: 15, position: 17 };
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValue({ data: { ...baseAssignment, calendar_position: 10 }, error: null }),
      maybeSingle: vi.fn().mockResolvedValue({ data: response, error: null }),
    };
    vi.mocked(supabase.from).mockReturnValue(query as never);
    expect(await calendarService.getTaskProgress('user-1', 15)).toEqual({
      assignment: { ...baseAssignment, position: 10 },
      response,
    });
  });

  it('keeps authorization errors from the calendar RPC visible', async () => {
    const error = { message: 'Authentication required', code: '42501' };
    vi.mocked(supabase.rpc).mockReturnValue({ abortSignal: vi.fn().mockResolvedValue({ data: null, error }) } as never);
    await expect(calendarService.getUserCalendar('user-1')).rejects.toBe(error);
    expect(supabase.from).not.toHaveBeenCalled();
  });

  it('calls the current save RPC with the complete fortune payload', async () => {
    const result = { task_id: 25, status: 'completed', completed_at: '2026-12-25T09:00:00Z', response: { solved: true, fortune_index: 0 } };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: result, error: null } as never);
    expect(await calendarService.saveTaskProgress(25, result.response, true)).toEqual(result);
    expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('save_task_progress', {
      p_task_id: 25, p_response: { solved: true, fortune_index: 0 }, p_complete: true,
    });
  });

  it('propagates a Supabase RPC failure', async () => {
    const error = { message: 'Задание ещё закрыто', code: 'P0001' };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error } as never);
    await expect(calendarService.saveTaskProgress(25, { solved: true, fortune_index: 1 }, true)).rejects.toBe(error);
  });

  it('rejects an empty RPC result', async () => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as never);
    await expect(calendarService.saveTaskProgress(25, { solved: true, fortune_index: 1 }, true)).rejects.toThrow('Сервер не вернул результат сохранения');
  });
});

describe('future letter RPC contract', () => {
  const common = { letter_id: 'letter-1', task_id: 16, status: 'completed', due_at: '2027-11-27T12:00:00Z' };
  it.each([
    { ...common, already_submitted: true },
    { ...common, already_submitted: false, completed_at: '2026-11-27T12:00:00Z', response: { letter_id: 'letter-1', deliver_on: common.due_at, scheduled: true } },
  ])('accepts both production response shapes', async data => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data, error: null } as never);
    expect(await calendarService.submitFutureLetter('private')).toEqual(data);
    expect(supabase.rpc).toHaveBeenCalledExactlyOnceWith('submit_future_letter', { p_body: 'private' });
  });
  it.each([null, {}, { ...common, already_submitted: false }, { ...common, due_at: 'invalid', already_submitted: true }])('rejects unconfirmed storage %j', async data => {
    vi.mocked(supabase.rpc).mockResolvedValue({ data, error: null } as never);
    await expect(calendarService.submitFutureLetter('private')).rejects.toThrow('Сервер не подтвердил');
  });
  it('propagates submission errors', async () => {
    const error = { message: 'unavailable' };
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error } as never);
    await expect(calendarService.submitFutureLetter('private')).rejects.toBe(error);
  });
});
