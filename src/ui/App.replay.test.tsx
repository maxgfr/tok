import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { clearAll, saveSession, type SessionRecord, type VideoRef } from '../store/db.ts'
import { App } from './App.tsx'

const readVideo = vi.hoisted(() => vi.fn<(ref: VideoRef) => Promise<Blob>>())
vi.mock('../record/videoStore.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../record/videoStore.ts')>()),
  readVideo,
}))

const filmed = (id: string, parts: number): SessionRecord => ({
  id,
  sportId: 'beach-rackets',
  mode: 'rally',
  startedAt: 1000,
  endedAt: 20_000,
  sensors: [],
  rallies: [{ startedAt: 2000, endedAt: 3000, hits: [], endReason: 'manual', count: 4 }],
  match: null,
  videos: Array.from({ length: parts }, (_, i) => ({
    file: `${id}-${i + 1}.mp4`,
    store: 'idb' as const,
    mimeType: 'video/mp4',
    startedAt: 1000,
    bytes: 5,
  })),
})

beforeEach(async () => {
  await clearAll()
  // Told apart by their size: every film of "b" is longer.
  readVideo.mockImplementation(
    async (ref) =>
      new Blob([ref.file.startsWith('b') ? 'long film' : 'film'], { type: 'video/mp4' }),
  )
  Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => {} })
})

test('opening the replay of another session starts at its own first part', async () => {
  await saveSession(filmed('a', 2))
  await saveSession(filmed('b', 1))
  const shared: File[] = []
  Object.assign(navigator, {
    canShare: () => true,
    share: async ({ files }: { files: File[] }) => void shared.push(...files),
  })
  const user = userEvent.setup()
  window.location.hash = '#/replay/a'
  render(<App />)
  await user.click(await screen.findByRole('tab', { name: 'Part 2' }))
  await vi.waitFor(() => expect(readVideo.mock.lastCall?.[0].file).toBe('a-2.mp4'))
  act(() => {
    window.location.hash = '#/replay/b'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  await vi.waitFor(() => expect(readVideo.mock.lastCall?.[0].file).toBe('b-1.mp4'))
  await vi.waitFor(() =>
    expect(screen.getByRole('button', { name: 'Share' })).toHaveProperty('disabled', false),
  )
  await user.click(screen.getByRole('button', { name: 'Share' }))
  expect(shared.map((f) => f.size)).toEqual(['long film'.length])
})

test('tapping the part already shown leaves it playing', async () => {
  await saveSession(filmed('a', 2))
  const user = userEvent.setup()
  window.location.hash = '#/replay/a'
  render(<App />)
  const share = await screen.findByRole('button', { name: 'Share' })
  await vi.waitFor(() => expect(share).toHaveProperty('disabled', false))
  await user.click(screen.getByRole('tab', { name: 'Part 1' }))
  await vi.waitFor(() => expect(share).toHaveProperty('disabled', false))
})

test('a part cut short by a crash does not list the rallies of the next one', async () => {
  const session = filmed('a', 2)
  const rally = (startedAt: number, count: number) => ({
    startedAt,
    endedAt: startedAt + 1000,
    hits: [],
    endReason: 'manual' as const,
    count,
  })
  session.rallies = [rally(2000, 4), rally(12_000, 9)]
  session.videos![1]!.startedAt = 11_000
  await saveSession(session)
  const user = userEvent.setup()
  window.location.hash = '#/replay/a'
  render(<App />)
  await screen.findByRole('button', { name: 'Best rally — 4' })
  expect(screen.queryByRole('button', { name: /jump to rally 2/i })).toBeNull()
  await user.click(screen.getByRole('tab', { name: 'Part 2' }))
  await screen.findByRole('button', { name: 'Best rally — 9' })
})
