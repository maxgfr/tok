import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test } from 'vitest'
import {
  clearAll,
  getSession,
  getVideoBlob,
  putVideoBlob,
  saveSession,
  takeUnfinished,
  updateSession,
  type SessionRecord,
} from '../../store/db.ts'
import { SessionDetail } from './SessionDetail.tsx'

const hits = (n: number, start: number) =>
  Array.from({ length: n }, (_, i) => ({
    t: start + i * 600,
    sources: ['audio' as const],
    confidence: 1,
  }))
const rally = (n: number, start: number) => ({
  startedAt: start,
  endedAt: start + n * 600,
  hits: hits(n, start),
  endReason: 'manual' as const,
})
const session: SessionRecord = {
  id: 's1',
  sportId: 'beach-rackets',
  mode: 'rally',
  startedAt: 1000,
  endedAt: 60_000,
  sensors: ['audio'],
  rallies: [rally(5, 1000), rally(12, 20_000)],
  match: null,
}

beforeEach(async () => {
  await clearAll()
  await saveSession(session)
})

test("a rally's count can be corrected afterwards", async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 2' }))
  const field = screen.getByRole('spinbutton', { name: 'Hits in rally 2' })
  await user.clear(field)
  await user.type(field, '10')
  await user.click(screen.getByRole('button', { name: 'Save' }))
  await expect.poll(async () => (await getSession('s1'))?.rallies[1]?.count).toBe(10)
  expect(await screen.findByRole('cell', { name: '10' })).toBeTruthy()
})

test('a rally that was not one can be deleted', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 1' }))
  await user.click(screen.getByRole('button', { name: 'Delete rally' }))
  await expect.poll(async () => (await getSession('s1'))?.rallies.length).toBe(1)
})

test('a rally deleted by mistake comes back with Undo', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 1' }))
  await user.click(screen.getByRole('button', { name: 'Delete rally' }))
  await screen.findByText('Rally 1 deleted.')
  await user.click(screen.getByRole('button', { name: 'Undo' }))
  await expect.poll(async () => (await getSession('s1'))?.rallies).toEqual(session.rallies)
  // Stored first, then shown: the message goes a moment later.
  await waitFor(() => expect(screen.queryByText('Rally 1 deleted.')).toBeNull())
})

const correctTo = async (user: ReturnType<typeof userEvent.setup>, n: number, value: string) => {
  await user.click(await screen.findByRole('button', { name: `Correct rally ${n}` }))
  const field = screen.getByRole('spinbutton')
  await user.clear(field)
  if (value) await user.type(field, value)
  await user.click(screen.getByRole('button', { name: 'Save' }))
}

test('Undo puts back the rally as it was deleted, in its place among those left', async () => {
  const user = userEvent.setup()
  await saveSession({
    ...session,
    rallies: [rally(5, 1000), rally(12, 20_000), rally(3, 30_000), rally(9, 40_000)],
  })
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 3' }))
  // Another tab corrects that rally before it is deleted here, then deletes the first one.
  await updateSession('s1', (s) => ({
    ...s,
    rallies: s.rallies.map((r, i) => (i === 2 ? { ...r, count: 4 } : r)),
  }))
  await user.click(screen.getByRole('button', { name: 'Delete rally' }))
  const undo = await screen.findByRole('button', { name: 'Undo' })
  await updateSession('s1', (s) => ({ ...s, rallies: s.rallies.slice(1) }))
  await user.click(undo)
  await expect
    .poll(async () => (await getSession('s1'))?.rallies.map((r) => r.count ?? r.hits.length))
    .toEqual([12, 4, 9])
})

test('a correction keeps the one another tab made meanwhile', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await screen.findByRole('button', { name: 'Correct rally 1' })
  await updateSession('s1', (s) => ({
    ...s,
    rallies: s.rallies.map((r, i) => (i === 0 ? { ...r, count: 40 } : r)),
  }))
  await correctTo(user, 2, '30')
  await expect
    .poll(async () => (await getSession('s1'))?.rallies.map((r) => r.count))
    .toEqual([40, 30])
})

test('a session deleted in another tab does not come back with a correction', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await screen.findByRole('button', { name: 'Correct rally 1' })
  await clearAll()
  await correctTo(user, 1, '9')
  await screen.findByRole('heading', { name: 'This session is gone' })
  expect(await getSession('s1')).toBeUndefined()
})

test('a count is read as typed, and one no rally can reach is refused', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await correctTo(user, 1, '1e3')
  await expect.poll(async () => (await getSession('s1'))?.rallies[0]?.count).toBe(1000)
  await correctTo(user, 1, '99999999999')
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect((await getSession('s1'))?.rallies[0]?.count).toBe(1000)
})

test('the keyboard stays in the table while a rally is corrected', async () => {
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 2' }))
  expect(document.activeElement).toBe(screen.getByRole('spinbutton'))
  await user.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Correct rally 2')
})

test('a session whose film could not be saved to the end says so', async () => {
  const film = { store: 'idb' as const, mimeType: 'video/mp4', startedAt: 1000 }
  await saveSession({
    ...session,
    videos: [{ ...film, file: 's1-1.mp4', bytes: 10, incomplete: true }],
  })
  await saveSession({
    ...session,
    id: 's2',
    videos: [{ ...film, file: 's2-1.mp4', bytes: 0, incomplete: true }],
  })
  const { unmount } = render(<SessionDetail id="s1" />)
  await screen.findByText(/the end of the film could not be saved/i)
  expect(screen.getByRole('link', { name: /watch the replay/i })).toBeTruthy()
  unmount()
  render(<SessionDetail id="s2" />)
  await screen.findByText(/the film could not be saved/i)
  expect(screen.queryByRole('link', { name: /watch the replay/i })).toBeNull()
})

test('a session taken up again in another tab keeps its film when it is deleted here', async () => {
  const film = {
    file: 's1-1.mp4',
    store: 'idb' as const,
    mimeType: 'video/mp4',
    startedAt: 1000,
    bytes: 5,
  }
  await saveSession({ ...session, endedAt: null, videos: [film], live: { input: 'manual' } })
  await putVideoBlob(film.file, new Blob(['video']))
  const user = userEvent.setup()
  render(<SessionDetail id="s1" />)
  await user.click(await screen.findByRole('button', { name: 'Delete session' }))
  await takeUnfinished('s1', (s) => ({ ...s, id: 's2' }))
  await user.click(screen.getByRole('button', { name: 'Delete for good' }))
  await waitFor(() => expect(window.location.hash).toBe('#/history'))
  expect((await getSession('s2'))?.videos).toEqual([film])
  expect(await getVideoBlob(film.file)).toBeDefined()
})
