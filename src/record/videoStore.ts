// Where recordings live: each chunk goes to IndexedDB as it comes and the file
// is put back together when read, so a long session never sits in RAM and a tab
// closed while filming keeps all but the last seconds. (Earlier versions wrote
// to OPFS where they could, but a file there stays empty until it is closed:
// those recordings are still read, moved and deleted here.) Appended chunks
// come from MediaRecorder, positioned ones from the MP4 muxer.

import {
  deleteVideoBlob,
  deleteVideoChunks,
  getVideoBlob,
  getSession,
  getVideoChunks,
  listSummaries,
  listVideoKeys,
  putVideoChunk,
  type VideoChunkRecord,
  type VideoRef,
} from '../store/db.ts'
import { heldSessions } from './hold.ts'

// The OPFS root belongs to the whole origin, and the old address, on
// maxgfr.github.io, shared it with other apps: the directory carries the app's
// name. Earlier versions wrote to a generic `recordings` directory another app
// may use too, so in there only files a session points to are ever touched.
const DIR = 'tok-recordings'
const LEGACY_DIR = 'recordings'

export interface VideoWriter {
  store: VideoRef['store']
  write: (chunk: Blob) => void
  /** Flushes everything; resolves to the bytes saved. */
  close: () => Promise<number>
}

async function recordingsDir(name = DIR): Promise<FileSystemDirectoryHandle | null> {
  try {
    const root = await navigator.storage?.getDirectory?.()
    // The legacy directory is only read, never created.
    return root ? await root.getDirectoryHandle(name, { create: name === DIR }) : null
  } catch {
    return null
  }
}

/** A recording's file: in this app's directory, else where an earlier version left it. */
async function readOpfs(name: string): Promise<File | null> {
  for (const dirName of [DIR, LEGACY_DIR]) {
    try {
      const file = await (await (await recordingsDir(dirName))?.getFileHandle(name))?.getFile()
      // Empty: the tab died before the file was closed (OPFS keeps writes aside until then).
      if (file && file.size > 0) return file
    } catch {
      // Not in this one.
    }
  }
  return null
}

/**
 * The recordings of this app that were written to OPFS: what sessions say of
 * them is the only proof that a file of the shared directory is tok's. One kept
 * in IndexedDB says nothing of a file there with the same name.
 */
async function opfsRecordings(): Promise<Set<string>> {
  const filmed = (await listSummaries()).filter((s) => s.videoFiles.length > 0)
  const sessions = await Promise.all(filmed.map((s) => getSession(s.id)))
  const refs = sessions.flatMap((s) => s?.videos ?? [])
  return new Set(refs.filter((v) => v.store === 'opfs').map((v) => v.file))
}

/**
 * Removes a recording written to OPFS: from this app's directory, else from
 * the shared one. Never both: moved to the first, it is no longer in the
 * second, where a file of that name would be another app's.
 */
async function removeOpfs(name: string): Promise<void> {
  for (const dirName of [DIR, LEGACY_DIR]) {
    try {
      const dir = await recordingsDir(dirName)
      if (!dir) continue
      await dir.removeEntry(name)
      return
    } catch (error) {
      // Any other refusal (locked by a recording) means it is there: look no further.
      if ((error as DOMException).name !== 'NotFoundError') return
    }
  }
}

type Movable = FileSystemFileHandle & { move?: (to: FileSystemDirectoryHandle) => Promise<void> }

const hasFile = (dir: FileSystemDirectoryHandle, name: string): Promise<boolean> =>
  dir.getFileHandle(name).then(
    () => true,
    () => false,
  )

/**
 * Moves the recordings sessions point to out of the legacy directory, where the
 * browser can move files. Where it cannot they stay, and are read from there.
 */
async function moveLegacyRecordings(): Promise<void> {
  const legacy = await recordingsDir(LEGACY_DIR)
  const dir = legacy && (await recordingsDir())
  if (!legacy || !dir) return
  for (const name of await opfsRecordings()) {
    try {
      // Already moved: a file still there is not ours.
      if (await hasFile(dir, name)) continue
      const handle = (await legacy.getFileHandle(name)) as Movable
      if (!handle.move) return
      await handle.move(dir)
    } catch {
      // Not there, or locked: left where it is.
    }
  }
}

/** Film held in memory while the storage refuses it; past that, the rest is not kept. */
const MAX_WAITING = 32 * 2 ** 20

/** Told when the storage starts to refuse the film, and when all of it is saved again. */
type OnSaving = (saving: boolean) => void

/**
 * Saves a recording's pieces in the order they were made. One the storage
 * refuses is tried again with the next: a disk full for a moment costs nothing,
 * and if it stays full, what was saved before is still a film.
 */
function savePieces(file: string, onSaving?: OnSaving) {
  const waiting: VideoChunkRecord[] = []
  let waitingBytes = 0
  let seq = 0
  let end = 0
  let saving = true
  // A piece left out: the ones after it could not be read.
  let cut = false
  let queue: Promise<void> = Promise.resolve()
  const tell = (now: boolean) => {
    if (now === saving) return
    saving = now
    onSaving?.(now)
  }
  const flush = async () => {
    for (let next = waiting[0]; next; next = waiting[0]) {
      try {
        await putVideoChunk(next)
      } catch {
        tell(false)
        return
      }
      waiting.shift()
      waitingBytes -= next.data.size
      end = Math.max(end, next.position + next.data.size)
    }
    if (!cut) tell(true)
  }
  const retry = () => (queue = queue.then(flush))
  return {
    /** Resolves once the piece is saved, or refused for now. Never rejects. */
    add: (data: Blob, position: number): Promise<void> => {
      if (!saving && waitingBytes + data.size > MAX_WAITING) cut = true
      if (cut) return retry()
      waiting.push({ file, seq: seq++, position, data, at: Date.now() })
      waitingBytes += data.size
      return retry()
    },
    /** A last try, then the size of what is saved. */
    finish: async (): Promise<number> => {
      await retry()
      return end
    },
  }
}

export async function openVideoWriter(file: string, onSaving?: OnSaving): Promise<VideoWriter> {
  let made = 0
  const pieces = savePieces(file, onSaving)
  return {
    store: 'idb',
    write: (chunk) => {
      void pieces.add(chunk, made)
      made += chunk.size
    },
    close: () => pieces.finish(),
  }
}

/** A positioned write, as an MP4 muxer emits them. */
export interface VideoChunk {
  type: 'write'
  data: Uint8Array
  position: number
}

export interface VideoSink {
  store: VideoRef['store']
  /** Takes positioned writes; closing it saves the file. */
  stream: WritableStream<VideoChunk>
  /** Resolves to the file's size once the stream has closed and the file is saved. */
  saved: Promise<number>
}

/** Like `openVideoWriter`, for a muxer that writes at byte positions. */
export async function openVideoSink(file: string, onSaving?: OnSaving): Promise<VideoSink> {
  let resolveSaved: (bytes: number) => void = () => {}
  let rejectSaved: (error: unknown) => void = () => {}
  const saved = new Promise<number>((resolve, reject) => {
    resolveSaved = resolve
    rejectSaved = reject
  })
  saved.catch(() => {})
  const pieces = savePieces(file, onSaving)
  return {
    store: 'idb',
    saved,
    stream: new WritableStream<VideoChunk>({
      // A copy: the muxer may reuse its buffer once the write resolves.
      write: (chunk) => pieces.add(new Blob([chunk.data.slice()]), chunk.position),
      close: async () => resolveSaved(await pieces.finish()),
      abort: (reason) => rejectSaved(reason),
    }),
  }
}

/**
 * A recording kept in IndexedDB chunks, as one Blob. Appended chunks are
 * joined as they are (the Blobs stay on disk); writes that went back to an
 * earlier position are laid out in memory.
 */
async function joinChunks(file: string, type: string): Promise<Blob | null> {
  const chunks = await getVideoChunks(file)
  if (chunks.length === 0) return null
  let end = 0
  const appended = chunks.every((c) => {
    const inOrder = c.position === end
    end += c.data.size
    return inOrder
  })
  if (appended)
    return new Blob(
      chunks.map((c) => c.data),
      { type },
    )
  const size = Math.max(...chunks.map((c) => c.position + c.data.size))
  const bytes = new Uint8Array(size)
  for (const c of chunks) bytes.set(new Uint8Array(await c.data.arrayBuffer()), c.position)
  return new Blob([bytes], { type })
}

export async function readVideo(ref: VideoRef): Promise<Blob | null> {
  // Saved whole by an older version, else in chunks.
  if (ref.store === 'idb')
    return (await getVideoBlob(ref.file)) ?? joinChunks(ref.file, ref.mimeType)
  const file = await readOpfs(ref.file)
  return file ? new Blob([file], { type: ref.mimeType }) : null
}

export async function deleteVideo(ref: VideoRef): Promise<void> {
  if (ref.store === 'idb') {
    await Promise.all([deleteVideoBlob(ref.file), deleteVideoChunks(ref.file)])
    return
  }
  await removeOpfs(ref.file)
}

/** A file written to this recently may be a recording still going: left alone. */
const FRESH_MS = 60_000

/**
 * Removes recordings no session points to any more: what a crash or a closed
 * tab left behind. `keep`: the files sessions refer to. Those of a session held
 * by a tab (hold.ts) stay too.
 */
export async function pruneRecordings(keep: ReadonlySet<string>): Promise<number> {
  let removed = 0
  // Named after their session: `<id>-<part>.<ext>`.
  const held = await heldSessions()
  const wanted = (name: string) => keep.has(name) || held.some((id) => name.startsWith(`${id}-`))
  const dir = await recordingsDir()
  if (dir) {
    for await (const [name, handle] of dir.entries()) {
      if (wanted(name) || handle.kind !== 'file') continue
      try {
        const file = await (handle as FileSystemFileHandle).getFile()
        if (Date.now() - file.lastModified < FRESH_MS) continue
        await dir.removeEntry(name)
        removed += 1
      } catch {
        // Locked by a recording, or gone already.
      }
    }
  }
  for (const name of await listVideoKeys()) {
    if (wanted(name)) continue
    const latest = Math.max(0, ...(await getVideoChunks(name)).map((c) => c.at))
    if (Date.now() - latest < FRESH_MS) continue
    await Promise.all([deleteVideoBlob(name), deleteVideoChunks(name)])
    removed += 1
  }
  return removed
}

/** At launch: the recordings a crash or a closed tab left with no session. */
export async function pruneOrphanRecordings(): Promise<number> {
  const keep = new Set((await listSummaries()).flatMap((s) => s.videoFiles))
  await moveLegacyRecordings()
  return pruneRecordings(keep)
}

/**
 * Removes every recording (Settings → delete everything). Call it before the
 * sessions are cleared: in the legacy directory, their list is what says which
 * files are this app's.
 */
export async function clearVideos(): Promise<void> {
  if (await recordingsDir(LEGACY_DIR)) {
    for (const name of await opfsRecordings()) await removeOpfs(name)
  }
  try {
    const root = await navigator.storage?.getDirectory?.()
    await root?.removeEntry(DIR, { recursive: true })
  } catch {
    // Nothing recorded yet.
  }
}
