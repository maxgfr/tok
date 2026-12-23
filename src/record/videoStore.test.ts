// @vitest-environment node
// Node's Blobs survive IndexedDB byte for byte; jsdom's do not.
import 'fake-indexeddb/auto'
import { beforeEach, expect, test, vi } from 'vitest'
import { clearAll, getVideoChunks, listVideoKeys, saveSession } from '../store/db.ts'
import { fakeLocks } from '../test/locks.ts'
import { holdFilms, holdRecordings } from './hold.ts'
import {
  clearVideos,
  deleteVideo,
  openVideoSink,
  openVideoWriter,
  pruneOrphanRecordings,
  pruneRecordings,
  readVideo,
} from './videoStore.ts'

beforeEach(async () => {
  await clearAll()
})

const ref = (file: string, mimeType = 'video/webm') => ({
  file,
  store: 'idb' as const,
  mimeType,
  startedAt: 0,
  bytes: 0,
})

test('without a writable OPFS, each chunk is saved as it comes, and read back whole', async () => {
  const writer = await openVideoWriter('a.webm')
  expect(writer.store).toBe('idb')
  writer.write(new Blob(['one-']))
  writer.write(new Blob(['two-']))
  // Already on disk before the end: a crash keeps what was filmed.
  await new Promise((r) => setTimeout(r, 0))
  expect((await getVideoChunks('a.webm')).length).toBeGreaterThan(0)
  writer.write(new Blob(['three']))
  expect(await writer.close()).toBe(13)
  const blob = await readVideo(ref('a.webm'))
  expect(await blob?.text()).toBe('one-two-three')
  expect(blob?.type).toBe('video/webm')
})

test("a muxer's positioned writes, one going back to patch the start, read back right", async () => {
  const sink = await openVideoSink('b.mp4')
  const writer = sink.stream.getWriter()
  const bytes = (s: string) => new TextEncoder().encode(s)
  await writer.write({ type: 'write', data: bytes('xxxx'), position: 0 })
  await writer.write({ type: 'write', data: bytes('body'), position: 4 })
  await writer.write({ type: 'write', data: bytes('head'), position: 0 })
  await writer.close()
  expect(await sink.saved).toBe(8)
  expect(await (await readVideo(ref('b.mp4', 'video/mp4')))?.text()).toBe('headbody')
})

test('a recording the tab died writing (an empty OPFS file) reads as no video', async () => {
  const file = (size: number) => ({ getFile: async () => new File([new Uint8Array(size)], 'f') })
  const dir = { getFileHandle: async (name: string) => file(name === 'empty.mp4' ? 0 : 3) }
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
  })
  try {
    const opfs = (name: string) => ({ ...ref(name, 'video/mp4'), store: 'opfs' as const })
    expect(await readVideo(opfs('empty.mp4'))).toBeNull()
    expect((await readVideo(opfs('kept.mp4')))?.size).toBe(3)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('what was filmed before the tab closed is there, even where OPFS can be written', async () => {
  // As in browsers: a file being written stays empty until it is closed.
  const handle = {
    getFile: async () => new File([], 'f'),
    createWritable: async () => ({ write: async () => {}, close: async () => {} }),
  }
  const dir = { getFileHandle: async () => handle }
  vi.stubGlobal('navigator', {
    storage: { getDirectory: async () => ({ getDirectoryHandle: async () => dir }) },
  })
  try {
    const sink = await openVideoSink('mp4.mp4')
    const data = new TextEncoder().encode('film')
    await sink.stream.getWriter().write({ type: 'write', data, position: 0 })
    const writer = await openVideoWriter('rec.webm')
    writer.write(new Blob(['film']))
    await new Promise((r) => setTimeout(r, 20))
    // Neither was closed.
    for (const [file, { store }] of [
      ['mp4.mp4', sink],
      ['rec.webm', writer],
    ] as const) {
      expect(await (await readVideo({ ...ref(file), store }))?.text()).toBe('film')
    }
  } finally {
    vi.unstubAllGlobals()
  }
})

test('deleting a recording removes its chunks', async () => {
  const writer = await openVideoWriter('c.webm')
  writer.write(new Blob(['x']))
  await writer.close()
  await deleteVideo(ref('c.webm'))
  expect(await getVideoChunks('c.webm')).toEqual([])
  expect(await readVideo(ref('c.webm'))).toBeNull()
})

/** Recordings written an hour ago: none of them still going. */
async function recordedLongAgo(names: string[]) {
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now - 3_600_000)
  for (const name of names) {
    const writer = await openVideoWriter(name)
    writer.write(new Blob(['x']))
    await writer.close()
  }
  vi.restoreAllMocks()
}

test('the cleanup removes recordings no session points to, and keeps the others', async () => {
  await recordedLongAgo(['kept.webm', 'lost.webm'])
  expect(await pruneRecordings(new Set(['kept.webm']))).toBe(1)
  expect(await listVideoKeys()).toEqual(['kept.webm'])
})

test('the recordings of a session a tab still holds are not cleaned away', async () => {
  await recordedLongAgo(['thrown-1.webm', 'other-1.webm'])
  vi.stubGlobal('navigator', { locks: fakeLocks() })
  try {
    const release = holdRecordings('thrown')
    expect(await pruneOrphanRecordings()).toBe(1)
    expect(await listVideoKeys()).toEqual(['thrown-1.webm'])
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(await pruneOrphanRecordings()).toBe(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('a session taken up again also holds the films made before it was cut short', async () => {
  await recordedLongAgo(['before-1.webm', 'now-1.webm', 'other-1.webm'])
  vi.stubGlobal('navigator', { locks: fakeLocks() })
  try {
    const release = holdFilms({ id: 'now', videos: [ref('before-1.webm'), ref('now-1.webm')] })
    expect(await pruneOrphanRecordings()).toBe(1)
    expect((await listVideoKeys()).sort()).toEqual(['before-1.webm', 'now-1.webm'])
    release()
    await new Promise((r) => setTimeout(r, 0))
    expect(await pruneOrphanRecordings()).toBe(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('a recording written to a moment ago may still be going: the cleanup leaves it', async () => {
  const writer = await openVideoWriter('live.webm')
  writer.write(new Blob(['x']))
  await writer.close()
  expect(await pruneRecordings(new Set())).toBe(0)
  expect(await listVideoKeys()).toEqual(['live.webm'])
})

test('at launch, a recording kept by a session survives and a lost one goes', async () => {
  await recordedLongAgo(['s-1.webm', 'crash.webm'])
  await saveSession({
    id: 's',
    sportId: 'beach-rackets',
    mode: 'rally',
    startedAt: 1,
    endedAt: 2,
    sensors: ['manual'],
    rallies: [],
    match: null,
    videos: [{ ...ref('s-1.webm'), bytes: 1 }],
  })
  expect(await pruneOrphanRecordings()).toBe(1)
  expect(await listVideoKeys()).toEqual(['s-1.webm'])
})

/** A minimal OPFS: directories of files, written long ago, that can be moved. */
function fakeOpfs(tree: Record<string, string[]>) {
  const old = Date.now() - 3_600_000
  const dirs = new Map(Object.entries(tree).map(([d, files]) => [d, new Set(files)]))
  const fileHandle = (dir: string, name: string) => ({
    kind: 'file' as const,
    getFile: async () => new File(['x'], name, { lastModified: old }),
    move: async (to: { name: string }) => {
      dirs.get(dir)!.delete(name)
      dirs.get(to.name)!.add(name)
    },
  })
  const dirHandle = (dir: string) => ({
    name: dir,
    getFileHandle: async (name: string) => {
      if (!dirs.get(dir)!.has(name)) throw new DOMException('', 'NotFoundError')
      return fileHandle(dir, name)
    },
    removeEntry: async (name: string) => {
      if (!dirs.get(dir)!.delete(name)) throw new DOMException('', 'NotFoundError')
    },
    async *entries() {
      for (const name of dirs.get(dir)!) yield [name, fileHandle(dir, name)] as const
    },
  })
  const root = {
    getDirectoryHandle: async (dir: string, opts?: { create?: boolean }) => {
      if (!dirs.has(dir)) {
        if (!opts?.create) throw new DOMException('', 'NotFoundError')
        dirs.set(dir, new Set())
      }
      return dirHandle(dir)
    },
    removeEntry: async (dir: string) => void dirs.delete(dir),
  }
  vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } })
  return dirs
}

const session = (id: string, files: string[]) =>
  saveSession({
    id,
    sportId: 'beach-rackets',
    mode: 'rally',
    startedAt: 1,
    endedAt: 2,
    sensors: ['manual'],
    rallies: [],
    match: null,
    videos: files.map((file) => ({ ...ref(file, 'video/mp4'), store: 'opfs' as const, bytes: 1 })),
  })

test("recordings move out of the shared `recordings` directory, and another app's files stay", async () => {
  const dirs = fakeOpfs({ recordings: ['s-1.mp4', 'someone-else.mp4'] })
  try {
    await session('s', ['s-1.mp4'])
    expect(await pruneOrphanRecordings()).toBe(0)
    expect([...dirs.get('tok-recordings')!]).toEqual(['s-1.mp4'])
    expect([...dirs.get('recordings')!]).toEqual(['someone-else.mp4'])
    const opfs = { ...ref('s-1.mp4', 'video/mp4'), store: 'opfs' as const }
    expect((await readVideo(opfs))?.size).toBe(1)
  } finally {
    vi.unstubAllGlobals()
  }
})

test('a recording left in the legacy directory is still read, deleted and wiped', async () => {
  const dirs = fakeOpfs({ recordings: ['s-1.mp4', 's-2.mp4', 'someone-else.mp4'] })
  try {
    await session('s', ['s-1.mp4', 's-2.mp4'])
    const opfs = (file: string) => ({ ...ref(file, 'video/mp4'), store: 'opfs' as const })
    expect((await readVideo(opfs('s-1.mp4')))?.size).toBe(1)
    await deleteVideo(opfs('s-1.mp4'))
    expect([...dirs.get('recordings')!]).toEqual(['s-2.mp4', 'someone-else.mp4'])
    await clearVideos()
    expect([...dirs.get('recordings')!]).toEqual(['someone-else.mp4'])
    expect(dirs.has('tok-recordings')).toBe(false)
  } finally {
    vi.unstubAllGlobals()
  }
})

test("a file of the shared directory is another app's unless a session wrote it there", async () => {
  const dirs = fakeOpfs({ recordings: ['film.mp4', 'moved.mp4'], 'tok-recordings': ['moved.mp4'] })
  try {
    await saveSession({
      id: 's',
      sportId: 'beach-rackets',
      mode: 'rally',
      startedAt: 1,
      endedAt: 2,
      sensors: ['manual'],
      rallies: [],
      match: null,
      // One in IndexedDB, one that tok has moved to its own directory.
      videos: [ref('film.mp4', 'video/mp4'), { ...ref('moved.mp4', 'video/mp4'), store: 'opfs' }],
    })
    await pruneOrphanRecordings()
    expect([...dirs.get('recordings')!]).toEqual(['film.mp4', 'moved.mp4'])
    await deleteVideo({ ...ref('moved.mp4', 'video/mp4'), store: 'opfs' })
    expect([...dirs.get('recordings')!]).toEqual(['film.mp4', 'moved.mp4'])
    await clearVideos()
    expect(dirs.get('recordings')!.has('film.mp4')).toBe(true)
  } finally {
    vi.unstubAllGlobals()
  }
})

/** Refuses film while `full()` says so, as a disk with no room does. */
function refuseFilm(full: () => boolean) {
  const put = IDBObjectStore.prototype.put
  vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (this.name === 'videoChunks' && full()) throw new DOMException('full', 'QuotaExceededError')
    return put.call(this, value, key)
  })
}

test('film refused by a full storage is saved once there is room', async () => {
  let refusals = 1
  refuseFilm(() => refusals-- > 0)
  try {
    const said: boolean[] = []
    const writer = await openVideoWriter('full.webm', (saving) => said.push(saving))
    for (const part of ['one-', 'two-', 'three']) writer.write(new Blob([part]))
    expect(await writer.close()).toBe(13)
    expect(said).toEqual([false, true])
    expect(await (await readVideo(ref('full.webm')))?.text()).toBe('one-two-three')
  } finally {
    vi.restoreAllMocks()
  }
})

test('when the storage stays full, what was filmed before is kept, by either recorder', async () => {
  let full = false
  refuseFilm(() => full)
  try {
    const said: boolean[] = []
    const onSaving = (saving: boolean) => said.push(saving)
    const writer = await openVideoWriter('kept.webm', onSaving)
    writer.write(new Blob(['one-']))
    const sink = await openVideoSink('kept.mp4', onSaving)
    const muxer = sink.stream.getWriter()
    const bytes = (text: string) => new TextEncoder().encode(text)
    await muxer.write({ type: 'write', data: bytes('one-'), position: 0 })
    full = true
    writer.write(new Blob(['two']))
    await muxer.write({ type: 'write', data: bytes('two'), position: 4 })
    await muxer.close()
    expect([await writer.close(), await sink.saved]).toEqual([4, 4])
    expect(said).toEqual([false, false])
    expect(await (await readVideo(ref('kept.webm')))?.text()).toBe('one-')
    expect(await (await readVideo(ref('kept.mp4')))?.text()).toBe('one-')
  } finally {
    vi.restoreAllMocks()
  }
})
