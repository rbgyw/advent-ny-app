import { beforeEach, describe, expect, it, vi } from 'vitest';
import { attachmentsService } from '../src/services/attachments.service';

const mock = vi.hoisted(() => ({
  rpc: vi.fn(), upload: vi.fn(), download: vi.fn(), ready: vi.fn(),
}));
vi.mock('../src/lib/supabase', () => ({
  supabase: {
    rpc: (name: string, args: unknown) => ({ retry: () => mock.rpc(name, args) }),
    storage: { from: () => ({ upload: mock.upload, download: mock.download }) },
    from: () => {
      const query = { select: () => query, eq: () => query, maybeSingle: () => mock.ready() };
      return query;
    },
  },
}));
const reservation = { attachment_id: 'photo-1', storage_path: 'owner/photo-1.png', expires_at: '2099-12-25T00:00:00Z' };
const missing = { data: null, error: { message: 'Object not found' } };
const network = { message: 'Failed to fetch' };
const ready = { data: { id: reservation.attachment_id, storage_path: reservation.storage_path }, error: null };
const image = () => new File(['image'], 'photo.png', { type: 'image/png' });

beforeEach(() => {
  vi.resetAllMocks();
  mock.rpc.mockImplementation(async (name: string) => name.startsWith('reserve')
    ? { data: reservation, error: null, status: 200 } : { data: true, error: null, status: 200 });
  mock.upload.mockResolvedValue({ error: null });
  mock.download.mockResolvedValue(missing);
  mock.ready.mockResolvedValue({ data: null, error: null });
});

describe('attachment recovery', () => {
  it('reserves, uploads without upsert and confirms on the normal path', async () => {
    const file = image();
    await expect(attachmentsService.upload(17, file, 'owner')).resolves.toBe('photo-1');
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment', 'confirm_task_attachment']);
    expect(mock.upload).toHaveBeenCalledWith(reservation.storage_path, file, { contentType: file.type, upsert: false });
    expect(mock.download).not.toHaveBeenCalled();
  });

  it('keeps the original reservation after an absent object and retries the same path', async () => {
    const file = image();
    mock.upload.mockResolvedValueOnce({ error: network });
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toEqual(network);
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment']);
    await expect(attachmentsService.upload(17, file, 'owner')).resolves.toBe('photo-1');
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment', 'confirm_task_attachment']);
    expect(mock.upload).toHaveBeenCalledTimes(2);
    expect(mock.upload.mock.calls.every(call => call[0] === reservation.storage_path)).toBe(true);
  });

  it('confirms a lost upload response only if the object can be read and matches size and MIME', async () => {
    const file = image();
    mock.upload.mockResolvedValueOnce({ error: network });
    mock.download.mockResolvedValueOnce({ data: new Blob(['image'], { type: file.type }), error: null });
    await expect(attachmentsService.upload(17, file, 'owner')).resolves.toBe('photo-1');
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment', 'confirm_task_attachment']);
  });

  it('does not confirm an absent, denied or mismatching object', async () => {
    const file = image();
    mock.upload.mockResolvedValueOnce({ error: network });
    mock.download.mockResolvedValueOnce({ data: new Blob(['wrong-size'], { type: file.type }), error: null });
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toEqual(network);
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment']);
  });

  it('recognizes a ready row after a lost confirmation response', async () => {
    mock.rpc.mockImplementation(async (name: string) => name.startsWith('reserve')
      ? { data: reservation, error: null, status: 200 } : { data: null, error: network, status: 0 });
    mock.ready.mockResolvedValueOnce(ready);
    await expect(attachmentsService.upload(17, image(), 'owner')).resolves.toBe('photo-1');
    expect(mock.upload).toHaveBeenCalledTimes(1);
  });

  it('retries confirmation of an acknowledged upload rather than sending the object twice', async () => {
    const file = image();
    mock.rpc.mockResolvedValueOnce({ data: reservation, error: null, status: 200 })
      .mockResolvedValueOnce({ data: null, error: network, status: 0 });
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toEqual(network);
    await expect(attachmentsService.upload(17, file, 'owner')).resolves.toBe('photo-1');
    expect(mock.upload).toHaveBeenCalledTimes(1);
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_task_attachment', 'confirm_task_attachment', 'confirm_task_attachment']);
  });

  it('deduplicates parallel calls for the same file and owner', async () => {
    const file = image();
    await expect(Promise.all([attachmentsService.upload(17, file, 'owner'),
      attachmentsService.upload(17, file, 'owner')])).resolves.toEqual(['photo-1', 'photo-1']);
    expect(mock.upload).toHaveBeenCalledTimes(1);
    expect(mock.rpc.mock.calls.filter(call => call[0] === 'reserve_task_attachment')).toHaveLength(1);
  });

  it('does not replay a reservation with an unknown outcome', async () => {
    const file = image();
    mock.rpc.mockResolvedValueOnce({ data: null, error: network, status: 0 });
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toThrow('резервирование');
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toThrow('резервирование');
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.upload).not.toHaveBeenCalled();
  });

  it('does not create another reservation when the current one is expired', async () => {
    const file = image();
    mock.rpc.mockResolvedValueOnce({ data: { ...reservation, expires_at: '2000-01-01T00:00:00Z' }, error: null, status: 200 });
    mock.upload.mockResolvedValueOnce({ error: network });
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toEqual(network);
    await expect(attachmentsService.upload(17, file, 'owner')).rejects.toThrow('Upload reservation expired');
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.upload).toHaveBeenCalledTimes(1);
  });

  it('retains the replacement reservation without deleting the original photo', async () => {
    const file = image();
    mock.upload.mockResolvedValueOnce({ error: network });
    await expect(attachmentsService.replace('old', file, 'owner')).rejects.toEqual(network);
    await expect(attachmentsService.replace('old', file, 'owner')).resolves.toBe('photo-1');
    expect(mock.rpc.mock.calls.map(call => call[0])).toEqual(['reserve_attachment_replacement', 'confirm_task_attachment']);
  });
});
