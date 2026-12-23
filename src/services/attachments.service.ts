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
  promise?: Promise<string>;
};
const attempts = new WeakMap<File, Map<string, Attempt>>();

async function confirmReservation(reservation: Reservation): Promise<void> {
  const { error } = await supabase.rpc("confirm_task_attachment", {
    p_attachment_id: reservation.attachment_id,
  }).retry(false);
  if (!error) return;

  // A response can be lost after the DB transaction committed. The
  // existing ready-row visibility/RLS is authoritative; never mark ready
  // on the client or infer success merely from an upload HTTP response.
  const { data, error: readError } = await supabase.from("attachments")
    .select("id, storage_path")
    .eq("id", reservation.attachment_id)
    .eq("storage_path", reservation.storage_path)
    .eq("status", "ready")
    .maybeSingle();
  if (!readError && data?.id === reservation.attachment_id &&
      data.storage_path === reservation.storage_path) return;
  throw error;
}

async function finishUpload(attempt: Attempt, file: File, reserve: () => Promise<Reservation>): Promise<string> {
  let reservation = attempt.reservation;
  if (reservation) {
    // First reconcile the previous result. If it was actually successful,
    // a repeat must not consume another reservation or replace a ready file.
    try {
      await confirmReservation(reservation);
      return reservation.attachment_id;
    } catch (error) {
      // Only a known expired reservation is discarded. Unknown failures
      // keep the same path; storage writes never use upsert.
      if (reservation.expires_at && Date.parse(reservation.expires_at) <= Date.now()) {
        attempt.reservation = undefined;
        throw new Error("Upload reservation expired");
      }
    }
  } else {
    reservation = await reserve();
    attempt.reservation = reservation;
  }

  let uploadError: unknown;
  try {
    const { error } = await supabase.storage.from(BUCKET).upload(reservation.storage_path, file, {
      contentType: file.type,
      upsert: false,
    });
    if (error) uploadError = error;
  } catch (error) { uploadError = error; }

  // Even an upload error can mean the object was committed but the client
  // lost the response. The existing confirm RPC validates the object and
  // reservation server-side. On uncertainty, retain the reservation.
  try {
    await confirmReservation(reservation);
    return reservation.attachment_id;
  } catch (error) {
    if (uploadError) throw uploadError;
    throw error;
  }
}

function runUpload(file: File, ownerId: string | undefined, scope: string,
  reserve: () => Promise<Reservation>): Promise<string> {
  validatePhoto(file);
  const key = ownerId ? ownerId + ":" + scope : undefined;
  let scoped = attempts.get(file);
  if (!scoped) { scoped = new Map(); attempts.set(file, scoped); }
  const attempt = (key ? scoped.get(key) : undefined) ?? {};
  if (key) scoped.set(key, attempt);
  if (attempt.promise) return attempt.promise;
  const pending = finishUpload(attempt, file, reserve).then(id => {
    if (key && scoped?.get(key) === attempt) scoped.delete(key);
    return id;
  }).finally(() => { attempt.promise = undefined; });
  attempt.promise = pending;
  return pending;
}

function readReservation(data: unknown, message: string): Reservation {
  const reservation = data as Reservation | null;
  if (!reservation?.attachment_id || !reservation.storage_path) throw new Error(message);
  return reservation;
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
      const { data, error } = await supabase.rpc("reserve_task_attachment", {
        p_task_id: taskId,
        p_file_name: file.name,
        p_mime_type: file.type,
        p_file_size: file.size,
      }).retry(false);
      if (error) throw error;
      return readReservation(data, "Сервер не вернул резервацию загрузки.");
    });
  },

  async replace(attachmentId: string, file: File, ownerId?: string): Promise<string> {
    return runUpload(file, ownerId, "replace:" + attachmentId, async () => {
      const { data, error } = await supabase.rpc("reserve_attachment_replacement", {
        p_attachment_id: attachmentId,
        p_file_name: file.name,
        p_mime_type: file.type,
        p_file_size: file.size,
      }).retry(false);
      if (error) throw error;
      return readReservation(data, "Сервер не вернул резервацию замены.");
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
