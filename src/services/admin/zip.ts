import { Zip, ZipPassThrough } from 'fflate'

export function createArchive() {
  const blobs: BlobPart[] = []
  let failure: Error | null = null
  const zip = new Zip((error, data) => {
    if (error) failure = error
    else blobs.push(new Uint8Array(data))
  })

  return {
    add(path: string, data: Uint8Array) {
      const file = new ZipPassThrough(path)
      zip.add(file)
      file.push(data, true)
    },
    finish() {
      zip.end()
      if (failure) throw failure
      return new Blob(blobs, { type: 'application/zip' })
    },
    terminate() {
      zip.terminate()
    },
  }
}
