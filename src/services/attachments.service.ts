import { supabase } from "../lib/supabase";

export const MAX_ATTACHMENT_SIZE = 5 * 1024 * 1024;
export const MAX_ATTACHMENTS = 3;

const ALLOWED_TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

const BUCKET = "task-attachments";

export type TaskAttachment = {
  id: string;
  task_id: number;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size: number;
};

type Reservation = {
  attachment_id: string;
  storage_path: string;
  expires_at: string;
};

export function validatePhoto(file: File): void {
  if (!ALLOWED_TYPES.has(file.type)) {
    throw new Error("Выберите фотографию JPG, PNG или WebP.");
  }

  if (file.size < 1 || file.size > MAX_ATTACHMENT_SIZE) {
    throw new Error("Размер каждой фотографии должен быть от 1 байта до 5 МБ.");
  }
}

// Retain the exact selected File and reservation only in this page, scoped
// to the authenticated owner and operation. Never persist files or tokens.
type Attempt = {
  reservation?: Reservation;
  uploaded?: boolean;
  reserveUncertain?: boolean;
  promise?: Promise<string>;
};
const attempts = new WeakMap<File, Map<string, Attempt>>();

class UncertainReservationError extends Error {
  constructor() {
    super("Не удалось подтвердить резервирование. Проверьте список фотографий. Если фото нет, отмените повтор и попробуйте после освобождения незавершённых резервов.");
  }
}

async function readyExists(reservation: Reservation): Promise<boolean> {
  const { data, error } = await supabase.from("attachments")
    .select("id, storage_path")
    .eq("id", reservation.attachment_id)
    .eq("storage_path", reservation.storage_path)
    .eq("status", "ready")
    .maybeSingle();
  if (error) throw error;
  return data?.id === reservation.attachment_id && data.storage_path === reservation.storage_path;
}

async function confirmReservation(reservation: Reservation): Promise<void> {
  const { error } = await supabase.rpc("confirm_task_attachment", {
    p_attachment_id: reservation.attachment_id,
  }).retry(false);
  if (!error) return;

  // A response can be lost after the DB transaction committed.
  // Existing ready-row visibility/RLS is authoritative.
  if (await readyExists(reservation)) return;
  throw error;
}

async function objectMatches(reservation: Reservation, file: File): Promise<boolean> {
  // Do not call confirm after a failed upload without independent evidence.
  // Some Storage policies hide pending objects. A denied read is not proof
  // of absence and must never be treated as success.
  try {
    const { data, error } = await supabase.storage.from(BUCKET).download(reservation.storage_path);
    return !error && !!data && data.size === file.size && data.type === file.type;
  } catch { return false; }
}

async function finishUpload(attempt: Attempt, file: File, reserve: () => Promise<Reservation>): Promise<string> {
  let reservation = attempt.reservation;
  if (reservation) {
    // Reconcile before another write. A completed upload may already be
    // ready even when the response to confirmation was lost.
    if (await readyExists(reservation)) return reservation.attachment_id;
    if (attempt.uploaded || await objectMatches(reservation, file)) {
      attempt.uploaded = true;
      await confirmReservation(reservation);
      return reservation.attachment_id;
    }
    if (reservation.expires_at && Date.parse(reservation.expires_at) <= Date.now()) {
      // Do not create another reservation based only on the browser clock.
      throw new Error("Upload reservation expired");
    }
  } else {
    if (attempt.reserveUncertain) throw new UncertainReservationError();
    try {
      reservation = await reserve();
      attempt.reservation = reservation;
    } catch (error) {
      if (error instanceof UncertainReservationError) attempt.reserveUncertain = true;
      throw error;
    }
  }

  let uploadError: unknown;
  try {
    const { error } = await supabase.storage.from(BUCKET).upload(reservation.storage_path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (error) uploadError = error;
  } catch (error) { uploadError = error; }

  if (uploadError && !await objectMatches(reservation, file)) throw uploadError;
  attempt.uploaded = true;
  await confirmReservation(reservation);
  return reservation.attachment_id;
}

function runUpload(file: File, ownerId: string | undefined, scope: string,
  reserve: () => Promise<Reservation>): Promise<string> {
  validatePhoto(file);
  const key = ownerId ? ownerId + ":" + scope : undefined;
  let scoped = attempts.get(file);
  if (!scoped) { scoped = new Map(); attempts.set(file, scoped); }
  const attempt: Attempt = (key ? scoped.get(key) : undefined) ?? {};
  if (key) scoped.set(key, attempt);
  if (attempt.promise) return attempt.promise;
  const pending = finishUpload(attempt, file, reserve).then(id => {
    if (key && scoped && scoped.get(key) === attempt) scoped.delete(key);
    return id;
  }).finally(() => { attempt.promise = undefined; });
  attempt.promise = pending;
  return pending;
}

function readReservation(data: unknown): Reservation {
  const reservation = data as Reservation | null;
  if (!reservation?.attachment_id || !reservation.storage_path) throw new UncertainReservationError();
  return reservation;
}

function checkReservationError(error: unknown, status: number): void {
  if (!error) return;
  // A gateway/network failure cannot distinguish a rejected reservation
  // from a committed transaction whose response was lost.
  if (!status || status === 408 || status >= 500) throw new UncertainReservationError();
  throw error;
}

export const attachmentsService = {
  async list(taskId: number): Promise<TaskAttachment[]> {
    const { data, error } = await supabase
      .from("attachments")
      .select("id, task_id, storage_path, file_name, mime_type, file_size")
      .eq("task_id", taskId)
      .eq("status", "ready")
      .order("created_at");

    if (error) throw error;

    return (data ?? []) as TaskAttachment[];
  },

  async download(path: string): Promise<Blob> {
    const { data, error } = await supabase.storage.from(BUCKET).download(path);

    if (error) throw error;
    if (!data) throw new Error("Не удалось получить фотографию.");

    return data;
  },

  async upload(taskId: number, file: File, ownerId?: string): Promise<string> {
    return runUpload(file, ownerId, "task:" + taskId, async () => {
      // A reserve RPC is a mutation. Never replay it automatically on a
      // lost response; only the backend can make it fully idempotent.
      const { data, error, status } = await supabase.rpc("reserve_task_attachment", {
        p_task_id: taskId,
        p_file_name: file.name,
        p_mime_type: file.type,
        p_file_size: file.size,
      }).retry(false);
      checkReservationError(error, status);
      return readReservation(data);
    });
  },

  async replace(attachmentId: string, file: File, ownerId?: string): Promise<string> {
    return runUpload(file, ownerId, "replace:" + attachmentId, async () => {
      const { data, error, status } = await supabase.rpc("reserve_attachment_replacement", {
        p_attachment_id: attachmentId,
        p_file_name: file.name,
        p_mime_type: file.type,
        p_file_size: file.size,
      }).retry(false);
      checkReservationError(error, status);
      return readReservation(data);
    });
  },

  async remove(attachmentId: string): Promise<boolean> {
    const { data, error } = await supabase.rpc("delete_task_attachment", {
      p_attachment_id: attachmentId,
    }).retry(false);

    if (error) throw error;

    return data === true;
  },
};
