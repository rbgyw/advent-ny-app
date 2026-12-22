import { defineStore } from "pinia";
import { campaignDate, canOpenAssignment, isPriorityCalendarDay } from "../utils/calendar";
import { calendarService } from "../services/calendar.service";
import type { CalendarTask } from "../types/models";
import { isCipherSolution } from "../utils/cipher";
import { isCrosswordSolution, type CrosswordValues } from "../utils/crossword";
import { isPairsSolution } from "../utils/pairs";
import { isTarotCardId, tarotCardId } from "../utils/tarot";
import { tarotService } from "../services/tarot.service";
import { isStereogramSolution } from "../utils/stereogram";
import {
  filmError,
  filmSubmissionOpen,
  normalizeFilm,
  type FilmRecommendation,
} from "../utils/film";
import { isRaskobkiSolution, type RaskobkiAnswer } from "../content/raskobki";
import { isNonogramSolution, type CellMark } from "../content/nonogram";
import { isFortuneIndex } from "../utils/fortune";

const CALENDAR_LOAD_TIMEOUT_MS = 45_000;
const calendarTimeout = new Error("Календарь не успел загрузиться. Попробуйте ещё раз.");

const pendingLoads = new WeakMap<object, { userId: string; position?: number; controller: AbortController; promise: Promise<void> }>();

const pendingPrefetch = new WeakMap<object, AbortController>();

interface CalendarState {
  tasks: CalendarTask[];

  loading: boolean;
  saving: boolean;

  error: string | null;
  saveError: string | null;
  saveErrorTaskId: number | null;

  currentUserId: string | null;
  loadVersion: number;
  loadedAt: number;
  loadedDate: string;
  initializedUserId: string | null;
}

function errorMessage(error: unknown, fallback: string): string {
  return typeof error === "object" && error !== null &&
    "message" in error && typeof error.message === "string"
    ? error.message
    : fallback;
}

export const useCalendarStore = defineStore("calendar", {
  state: (): CalendarState => ({
    tasks: [],

    loading: false,
    saving: false,

    error: null,
    saveError: null,
    saveErrorTaskId: null,

    currentUserId: null,
    loadVersion: 0,
    loadedAt: 0,
    loadedDate: "",
    initializedUserId: null,
  }),

  getters: {
    completedCount: (state) =>
      state.tasks.filter((item) => item.status === "completed").length,

    totalCount: (state) => state.tasks.length,

    progressPercent(): number {
      if (this.totalCount === 0) return 0;

      return Math.round((this.completedCount / this.totalCount) * 100);
    },
  },

  actions: {
    // 1. Загрузка персонального календаря
    async loadCalendar(userId: string, force = false, restartPending = false) {
      return this.loadData(userId, force, restartPending);
    },

    async loadTask(userId: string, position: number, force = false) {
      this.cancelPrefetch();
      return this.loadData(userId, force, false, position);
    },

    cancelPrefetch() {
      pendingPrefetch.get(this)?.abort();
      pendingPrefetch.delete(this);
    },

    async prefetchPriorityTasks(userId: string) {
      if (this.currentUserId !== userId || this.loading || this.saving || this.error || pendingPrefetch.has(this)) return;
      const today = campaignDate();
      const version = this.loadVersion;
      const ids = this.tasks.filter(item => !item.detailsLoaded && !item.task &&
        isPriorityCalendarDay(item.position) && canOpenAssignment(item, today)).map(item => item.task_id);
      if (!ids.length) return;
      const controller = new AbortController();
      pendingPrefetch.set(this, controller);
      const deadline = setTimeout(() => controller.abort(), 15_000);
      try {
        const details = await calendarService.getTaskDetails(userId, ids, controller.signal);
        if (controller.signal.aborted || version !== this.loadVersion || this.currentUserId !== userId || this.saving) return;
        for (const detail of details) {
          const current = this.tasks.find(item => item.id === detail.id && item.task_id === detail.task_id);
          if (current && detail.user_id === userId) Object.assign(current, detail);
        }
      } catch {
        // Optional read: never delay or mark the calendar as failed.
      } finally {
        clearTimeout(deadline);
        if (pendingPrefetch.get(this) === controller) pendingPrefetch.delete(this);
      }
    },

    async loadData(userId: string, force = false, restartPending = false, position?: number) {
      const pending = pendingLoads.get(this);
      if (pending?.userId === userId && pending.position === position && !restartPending) return pending.promise;
      if (this.saving && this.currentUserId === userId) return;
      const date = campaignDate();
      const summaryFresh = this.currentUserId === userId && this.loadedDate === date &&
        this.loadedAt > 0 && Date.now() - this.loadedAt < 30_000 && !this.error;
      const current = this.tasks.find(item => item.position === position);
      const detailsReady = current?.detailsLoaded || Boolean(current?.task);
      if (!force && !pending && summaryFresh && (position === undefined || (detailsReady && current?.task))) return;
      // If the assignment was locked, refresh its calendar date before checking again.
      const needSummary = !summaryFresh || position === undefined || Boolean(current && !canOpenAssignment(current, date));
      this.cancelPrefetch();
      pending?.controller.abort();
      const controller = new AbortController();
      const version = ++this.loadVersion;
      if (this.currentUserId !== userId) {
        this.tasks = [];
        this.saving = false;
        this.initializedUserId = null;
        this.loadedAt = 0;
        this.loadedDate = "";
        this.saveError = null;
        this.saveErrorTaskId = null;
      }
      this.currentUserId = userId;
      this.loading = true;
      this.saving = false;
      this.error = null;
      const promise = Promise.resolve().then(async () => {
        const { signal } = controller;
        let rejectOnAbort: (() => void) | undefined;
        const deadline = setTimeout(() => controller.abort(calendarTimeout), CALENDAR_LOAD_TIMEOUT_MS);
        try {
          signal.throwIfAborted();
          // Release the UI even if a transport ignores cancellation. A stale
          // attempt must never overwrite data from the current one.
          const request = async () => {
            const tasks = needSummary ? await calendarService.getUserCalendar(userId, {
              initialize: this.initializedUserId !== userId, signal,
            }) : this.tasks;
            signal.throwIfAborted();
            if (position === undefined) return tasks;
            const target = tasks.find(item => item.position === position);
            if (!target) return tasks;
            // RLS decides visibility even for direct task URLs. No other task is fetched.
            const [detail] = await calendarService.getTaskDetails(userId, [target.task_id], signal);
            signal.throwIfAborted();
            if (!detail || detail.user_id !== userId || detail.id !== target.id) {
              throw new Error("Не удалось загрузить задание. Попробуйте ещё раз.");
            }
            return tasks.map(item => item.id === detail.id ? detail : item);
          };
          const cancelled = new Promise<never>((_, reject) => {
            rejectOnAbort = () => reject(signal.reason);
            signal.addEventListener("abort", rejectOnAbort, { once: true });
          });
          const tasks = await Promise.race([cancelled, request()]);
          if (version !== this.loadVersion || controller.signal.aborted) return;
          this.tasks = tasks;
          this.initializedUserId = userId;
          if (needSummary) {
            this.loadedAt = Date.now();
            this.loadedDate = date;
          }
        } catch (error) {
          if (version !== this.loadVersion || (signal.aborted && signal.reason !== calendarTimeout)) return;
          controller.abort();
          this.error = errorMessage(signal.reason === calendarTimeout ? calendarTimeout : error, "Не удалось загрузить календарь");
        } finally {
          clearTimeout(deadline);
          if (rejectOnAbort) signal.removeEventListener("abort", rejectOnAbort);
          if (pendingLoads.get(this)?.controller === controller) pendingLoads.delete(this);
          if (version === this.loadVersion) this.loading = false;
        }
      });
      pendingLoads.set(this, { userId, position, controller, promise });
      return promise;
    },

    // 2. Общая функция сохранения
    async saveProgress(
      taskId: number,
      response: Record<string, unknown>,
      complete: boolean,
    ): Promise<boolean> {
      this.saveErrorTaskId = taskId;
      const userId = this.currentUserId;
      const version = this.loadVersion;

      if (!userId) {
        this.saveError = "Пользователь не авторизован";
        return false;
      }

      if (this.loading || this.saving) {
        this.saveError = "Дождитесь завершения операции";
        return false;
      }

      const assignment = this.tasks.find((item) => item.task_id === taskId);

      if (!assignment || !assignment.task) {
        this.saveError = "Задание не найдено или ещё не открыто";
        return false;
      }

      if (
        [
          "task-02",
          "task-04",
          "task-05",
          "task-11",
          "task-14",
          "task-19",
          "task-21",
        ].includes(assignment.task.slug) &&
        (!complete ||
          response.solved !== true ||
          Object.keys(response).length !== 1)
      ) {
        this.saveError = "Для этого задания сохраняется только верное решение";
        return false;
      }

      if (assignment.task.slug === "task-25") {
        const index = response.fortune_index;

        if (
          !complete ||
          response.solved !== true ||
          !isFortuneIndex(index) ||
          Object.keys(response).length !== 2
        ) {
          this.saveError = "Некорректные данные пожелания";
          return false;
        }
      }

      if (assignment.task.slug === "task-16") {
        this.saveError = "Письмо сохраняется только через форму письма в будущее.";
        return false;
      }

      if (assignment.task.slug === "task-06") {
        this.saveError = "Карта выбирается только один раз через колоду.";
        return false;
      }

      if (assignment.task.slug === "task-12") {
        if (
          !complete ||
          typeof response.title !== "string" ||
          typeof response.reason !== "string" ||
          Object.keys(response).length !== 2 ||
          filmError({ title: response.title, reason: response.reason })
        ) {
          this.saveError =
            "Укажите название фильма и проверьте длину комментария.";
          return false;
        }
        if (!filmSubmissionOpen(assignment.available_date)) {
          this.saveError = "Приём рекомендаций завершён 17 декабря.";
          return false;
        }
      }

      if (
        assignment.task.slug === "task-13" &&
        (!complete ||
          response.wish_made !== true ||
          Object.keys(response).length !== 1)
      ) {
        this.saveError = "Подтвердите, что желание загадано.";
        return false;
      }

      if (assignment.task.slug === "task-20" &&
        (!complete || Object.keys(response).length !== 1 ||
          response.wish_made !== true)) {
        this.saveError = "Некорректный результат поиска звезды.";
        return false;
      }

      this.saving = true;
      this.saveError = null;

      try {
        // Сохраняем на сервере
        await calendarService.saveTaskProgress(taskId, response, complete);

        // Пользователь мог выйти во время запроса
        if (version !== this.loadVersion || userId !== this.currentUserId) {
          return false;
        }

        // Загружаем актуальный статус и ответ
        const updated = await calendarService.getTaskProgress(userId, taskId);

        if (version !== this.loadVersion || userId !== this.currentUserId) {
          return false;
        }

        Object.assign(assignment, updated.assignment, { response: updated.response });

        return true;
      } catch (error) {
        if (version === this.loadVersion && userId === this.currentUserId) {
          this.saveErrorTaskId = taskId;
          this.saveError =
            errorMessage(error, "Не удалось сохранить задание");
        }

        return false;
      } finally {
        if (version === this.loadVersion && userId === this.currentUserId) {
          this.saving = false;
        }
      }
    },

    async submitFutureLetter(taskId: number, body: string): Promise<boolean> {
      const userId = this.currentUserId;
      const version = this.loadVersion;
      const assignment = this.tasks.find(item => item.task_id === taskId);
      if (!userId || this.loading || this.saving || assignment?.task?.slug !== 'task-16') return false;
      this.saveErrorTaskId = taskId;
      if (!body.trim() || body.trim().length > 6000) {
        this.saveError = 'Напишите письмо длиной до 6000 символов.';
        return false;
      }
      this.saving = true;
      this.saveError = null;
      try {
        const result = await calendarService.submitFutureLetter(body.trim());
        if (version !== this.loadVersion || userId !== this.currentUserId) return false;
        if (result.task_id !== taskId) throw new Error('Сервер вернул другое задание. Обновите календарь.');
        const updated = await calendarService.getTaskProgress(userId, taskId);
        if (version !== this.loadVersion || userId !== this.currentUserId) return false;
        if (updated.assignment.status !== 'completed' || !updated.response) {
          throw new Error('Не удалось подтвердить завершение. Повторите запрос.');
        }
        // Both RPC shapes confirm durable storage. A retry after a lost response
        // refreshes the same assignment without ever resending private text via progress.
        Object.assign(assignment, updated.assignment, { response: {
          ...updated.response, response: { letter_id: result.letter_id, deliver_on: result.due_at, scheduled: true },
        } });
        return true;
      } catch {
        if (version === this.loadVersion && userId === this.currentUserId) {
          this.saveErrorTaskId = taskId;
          this.saveError = 'Не удалось подтвердить сохранение письма. Повторите запрос — копия не создастся.';
        }
        return false;
      } finally {
        if (version === this.loadVersion && userId === this.currentUserId) this.saving = false;
      }
    },

    // 3. Сохранение черновика
    async saveDraft(
      taskId: number,
      response: Record<string, unknown>,
    ): Promise<boolean> {
      return this.saveProgress(taskId, response, false);
    },

    // 4. Завершение задания
    async completeCipherTask(
      taskId: number,
      letters: readonly string[],
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-02" || !isCipherSolution(letters))
        return false;
      if (assignment.status === "completed") return true;
      // No draft, raw answer, individual letters or failed attempt leaves the browser.
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completeCrosswordTask(
      taskId: number,
      values: Readonly<CrosswordValues>,
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-04" || !isCrosswordSolution(values))
        return false;
      if (assignment.status === "completed") return true;
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completePairsTask(
      taskId: number,
      pairs: readonly number[],
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-05" || !isPairsSolution(pairs))
        return false;
      if (assignment.status === "completed") return true;
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completeStereogramTask(
      taskId: number,
      letters: readonly string[],
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (
        assignment?.task?.slug !== "task-11" ||
        !isStereogramSolution(letters)
      )
        return false;
      if (assignment.status === "completed") return true;
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completeFilmTask(taskId: number, recommendation: FilmRecommendation): Promise<boolean> {
      const assignment = this.tasks.find(item => item.task_id === taskId);
      if (assignment?.task?.slug !== 'task-12') return false;
      const payload = normalizeFilm(recommendation), validation = filmError(payload);
      if (validation) { this.saveErrorTaskId = taskId; this.saveError = validation.message; return false; }
      if (assignment.status === 'completed') return true;
      return this.saveProgress(taskId, { ...payload }, true);
    },

    async completeWishTask(taskId: number): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-13") return false;
      if (assignment.status === "completed") return true;
      // The wish stays private: only the confirmation flag is saved.
      return this.saveProgress(taskId, { wish_made: true }, true);
    },

    async completeRaskobkiTask(
      taskId: number,
      answers: readonly RaskobkiAnswer[],
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-14" || !isRaskobkiSolution(answers))
        return false;
      if (assignment.status === "completed") return true;
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completeNonogramTask(
      taskId: number,
      cells: readonly CellMark[],
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);
      if (assignment?.task?.slug !== "task-21" || !isNonogramSolution(cells))
        return false;
      if (assignment.status === "completed") return true;
      return this.saveProgress(taskId, { solved: true }, true);
    },

    async completeFortuneTask(
      taskId: number,
      fortuneIndex: number,
    ): Promise<boolean> {
      const assignment = this.tasks.find((item) => item.task_id === taskId);

      if (assignment?.task?.slug !== "task-25") return false;

      if (assignment.status === "completed") {
        return isFortuneIndex(assignment.response?.response.fortune_index);
      }

      if (!isFortuneIndex(fortuneIndex)) {
        this.saveError = "Некорректное пожелание";
        return false;
      }

      const saved = await this.saveProgress(
        taskId,
        { solved: true, fortune_index: fortuneIndex },
        true,
      );
      if (!saved) return false;

      const updated = this.tasks.find((item) => item.task_id === taskId);
      if (updated?.status !== "completed" || !isFortuneIndex(updated.response?.response.fortune_index)) {
        this.saveError = "Не удалось загрузить сохранённое пожелание. Попробуйте ещё раз.";
        return false;
      }
      return true;
    },

    async drawTarotTask(taskId: number, candidate: number): Promise<boolean> {
      this.saveErrorTaskId = taskId;
      const userId = this.currentUserId;
      const version = this.loadVersion;

      const assignment = this.tasks.find((item) => item.task_id === taskId);

      if (
        !userId ||
        this.loading ||
        this.saving ||
        assignment?.task?.slug !== "task-06" ||
        !isTarotCardId(candidate)
      ) {
        return false;
      }

      if (assignment.status === "completed") {
        return tarotCardId(assignment.response?.response) !== null;
      }

      this.saving = true;
      this.saveError = null;

      try {
        await tarotService.claimCard(taskId, candidate);

        if (version !== this.loadVersion || userId !== this.currentUserId) {
          return false;
        }

        const updated = await calendarService.getTaskProgress(userId, taskId);

        if (version !== this.loadVersion || userId !== this.currentUserId) {
          return false;
        }

        Object.assign(assignment, updated.assignment, { response: updated.response });

        return true;
      } catch (error) {
        if (version === this.loadVersion && userId === this.currentUserId) {
          this.saveErrorTaskId = taskId;
          this.saveError =
            errorMessage(error, "Не удалось сохранить карту.");
        }

        return false;
      } finally {
        if (version === this.loadVersion && userId === this.currentUserId) {
          this.saving = false;
        }
      }
    },

    async completeTask(
      taskId: number,
      response: Record<string, unknown>,
    ): Promise<boolean> {
      return this.saveProgress(taskId, response, true);
    },

    // 5. Очистка состояния
    reset() {
      this.cancelPrefetch();
      pendingLoads.get(this)?.controller.abort();
      pendingLoads.delete(this);
      ++this.loadVersion;

      this.tasks = [];
      this.loading = false;
      this.saving = false;

      this.error = null;
      this.saveError = null;

      this.saveErrorTaskId = null;
      this.currentUserId = null;
      this.initializedUserId = null;
      this.loadedAt = 0;
      this.loadedDate = "";
    },
  },
});
