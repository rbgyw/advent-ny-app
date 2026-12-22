import { supabase } from "../lib/supabase";
import type {
  FutureLetterResult,
  Task,
  UserTask,
  TaskResponse,
  CalendarTask,
  SaveTaskProgressResult,
} from "../types/models";

type StoredAssignment = UserTask & { calendar_position?: number | null };

function readAssignment({ calendar_position, ...assignment }: StoredAssignment): UserTask {
  return { ...assignment, position: calendar_position ?? assignment.position };
}

const inconsistentCalendar = "Calendar assignments are inconsistent";

const transientReadStatuses = new Set([502, 503, 504, 520]);
const maxReadRetries = 2;

function waitBeforeRetry(ms: number, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, ms);
    signal.addEventListener('abort', finish, { once: true });
    if (signal.aborted) finish();
  });
}

async function readCalendarData<T extends { status: number; error: { message: string } | null; data: unknown }>(
  query: () => PromiseLike<T>,
  signal: AbortSignal,
): Promise<T['data']> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const result = await query();
    signal.throwIfAborted();
    if (!result.error) return result.data;
    const networkFailure = result.status === 0 && result.error.message.startsWith('TypeError:');
    if (attempt === maxReadRetries || (!networkFailure && !transientReadStatuses.has(result.status))) {
      throw result.error;
    }
    await waitBeforeRetry(300 * 2 ** attempt, signal);
  }
}

export const calendarService = {
  async getUserCalendar(userId: string, options: { initialize?: boolean; signal?: AbortSignal } = {}): Promise<CalendarTask[]> {
    const signal = options.signal ?? new AbortController().signal;
    signal.throwIfAborted();
    let initializationFailed = false;
    if (options.initialize !== false) {
      let { error } = await supabase.rpc("prepare_advent_calendar").abortSignal(signal);
      signal.throwIfAborted();
      if (error?.code === "PGRST202") {
        ({ error } = await supabase.rpc("initialize_user_calendar").abortSignal(signal));
      }
      if (error) {
        if (error.message !== inconsistentCalendar) throw error;
        initializationFailed = true;
      }
    }

    // Left embeds retain all assignments, even when task RLS hides future tasks.
    // Calendar windows need only visibility and the sport review flag, not full content.
    const assignments = await readCalendarData(() => supabase
      .from("user_tasks")
      .select("*,summary:tasks!user_tasks_task_id_fkey(id,slug,is_active,review:task_responses!task_responses_task_id_fkey(submitted_for_review:response->submitted_for_review))")
      .eq("user_id", userId)
      .eq("summary.review.user_id", userId)
      .order("position", { ascending: true }).abortSignal(signal).retry(false), signal);

    type SummaryRow = StoredAssignment & { summary: { id: number; slug: string; is_active: boolean; review: { submitted_for_review: unknown }[] } | null };
    const userTasks = ((assignments ?? []) as unknown as SummaryRow[]).map(({ summary, ...row }) => ({
      ...readAssignment(row),
      taskAvailable: summary?.is_active === true,
      reviewPending: summary?.slug === 'task-07' && summary.review.some(review => review.submitted_for_review === true),
      detailsLoaded: false,
      task: null,
      response: null,
    })).sort((left, right) => left.position - right.position);

    if (initializationFailed && (userTasks.length !== 25 ||
      userTasks.some((assignment, index) => assignment.position !== index + 1))) {
      throw new Error("Не удалось восстановить календарь. Попробуйте ещё раз.");
    }
    return userTasks;
  },

  /** Fetch content and the user's saved response only for requested assignments. */
  async getTaskDetails(userId: string, taskIds: number[], signal: AbortSignal): Promise<CalendarTask[]> {
    if (!taskIds.length) return [];
    const rows = await readCalendarData(() => supabase.from("user_tasks")
      .select("*,task:tasks!user_tasks_task_id_fkey(*,saved:task_responses!task_responses_task_id_fkey(*))")
      .eq("user_id", userId)
      .in("task_id", taskIds)
      .eq("task.saved.user_id", userId)
      .abortSignal(signal).retry(false), signal);
    type DetailRow = StoredAssignment & { task: (Task & { saved: TaskResponse[] }) | null };
    return ((rows ?? []) as unknown as DetailRow[]).map(({ task, ...row }) => {
      const { saved, ...content } = task ?? { saved: [] as TaskResponse[] };
      return {
        ...readAssignment(row),
        task: task ? content as Task : null,
        taskAvailable: task?.is_active === true,
        detailsLoaded: true,
        response: saved[0] ?? null,
      };
    });
  },

  async getTaskProgress(userId: string, taskId: number): Promise<{ assignment: UserTask; response: TaskResponse | null }> {
    const [assignment, response] = await Promise.all([
      supabase.from("user_tasks").select("*").eq("user_id", userId).eq("task_id", taskId).single(),
      supabase.from("task_responses").select("*").eq("user_id", userId).eq("task_id", taskId).maybeSingle(),
    ]);
    if (assignment.error) throw assignment.error;
    if (response.error) throw response.error;
    return { assignment: readAssignment(assignment.data as StoredAssignment), response: response.data as TaskResponse | null };
  },

  async submitFutureLetter(body: string): Promise<FutureLetterResult> {
    const { data, error } = await supabase.rpc("submit_future_letter", { p_body: body });
    if (error) throw error;
    if (!data || typeof data.letter_id !== 'string' || !data.letter_id ||
      !Number.isSafeInteger(data.task_id) ||
      data.status !== 'completed' ||
      typeof data.due_at !== 'string' || !Number.isFinite(Date.parse(data.due_at)) ||
      typeof data.already_submitted !== 'boolean' ||
      (!data.already_submitted && (typeof data.completed_at !== 'string' ||
        !Number.isFinite(Date.parse(data.completed_at)) || !data.response ||
        typeof data.response !== 'object' || Array.isArray(data.response)))) {
      throw new Error("Сервер не подтвердил сохранение письма. Повторите запрос.");
    }
    return data as FutureLetterResult;
  },

  async saveTaskProgress(
    taskId: number,
    response: Record<string, unknown>,
    complete = false,
  ): Promise<SaveTaskProgressResult> {
    const { data, error } = await supabase.rpc("save_task_progress", {
      p_task_id: taskId,
      p_response: response,
      p_complete: complete,
    });

    if (error) {
      throw error;
    }

    if (!data) {
      throw new Error("Сервер не вернул результат сохранения");
    }

    return data as SaveTaskProgressResult;
  },
};
