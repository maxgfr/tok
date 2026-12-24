import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { StrictMode } from 'react'
import { afterEach, beforeEach, expect, test } from 'vitest'
import {
  clearAll,
  exportAll,
  getSession,
  importAll,
  listSessions,
  saveSession,
  setSetting,
  type SessionRecord,
  type VideoRef,
} from '../store/db.ts'
import { fakeLocks } from '../test/locks.ts'
import { App } from './App.tsx'

beforeEach(async () => {
  await clearAll()
  window.location.hash = ''
  // Rallies end only when the player says so.
  await setSetting('autoEnd:table-tennis', 0)
})
afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  Reflect.deleteProperty(navigator, 'locks')
})

const show = (state: 'hidden' | 'visible') => {
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: state })
  document.dispatchEvent(new Event('visibilitychange'))
}

const hits = (sessions: SessionRecord[]) => sessions.map((s) => s.rallies.map((r) => r.hits.length))

/** The page is closed: what it stored on its way out is all that is left of it. */
async function reload(): Promise<SessionRecord> {
  await waitFor(async () => expect(await listSessions()).toHaveLength(1))
  act(() => show('hidden'))
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))))
  const [left] = await listSessions()
  // Unmounting ends the session, which a closed page never gets to do: put back what it had left.
  cleanup()
  await waitFor(async () => expect((await listSessions())[0]?.endedAt).not.toBeNull())
  await saveSession(left!)
  act(() => show('visible'))
  window.location.hash = '#/live'
  render(<App />)
  return left!
}

/** Two rallies' worth: one ended with 2 hits, one still going with 3. */
async function playThenReload(user: ReturnType<typeof userEvent.setup>) {
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  for (let i = 0; i < 2; i += 1) await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  for (let i = 0; i < 3; i += 1) await user.click(tapZone)
  return reload()
}

const offer = async () => within(await screen.findByRole('region', { name: 'Unfinished session' }))

test('a session cut short by a reload is offered back and goes on where it was', async () => {
  const user = userEvent.setup()
  const left = await playThenReload(user)
  expect((await offer()).getByText(/table tennis.*2 rallies/i)).toBeTruthy()
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  // The rally still open has kept its hits, and takes the next one.
  await user.click(await screen.findByRole('button', { name: /current rally: 3/i }))
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(screen.getByRole('button', { name: 'End' }))
  await screen.findByRole('heading', { name: 'Table tennis' })

  const sessions = await listSessions()
  expect(hits(sessions)).toEqual([[2, 4]])
  const [session] = sessions
  // The time played counts from the first start, and the open rally from its first hit.
  expect(session?.startedAt).toBe(left.startedAt)
  expect(session?.rallies[1]?.startedAt).toBe(left.rallies[1]?.startedAt)
  expect(session?.rallies[1]?.endedAt).toBeGreaterThan(left.rallies[1]!.endedAt)
  expect(session?.endedAt).toBeGreaterThanOrEqual(session!.rallies[1]!.endedAt)
  expect(session?.live).toBeUndefined()
})

test('a rally whose silence ended it while tok was closed is not made longer', async () => {
  const user = userEvent.setup()
  const left = await playThenReload(user)
  await setSetting('autoEnd:table-tennis', 0.01)
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  await waitFor(async () => {
    const rally = (await listSessions())[0]?.rallies[1]
    expect(rally?.endReason).toBe('timeout')
    expect(rally?.endedAt).toBe(left.rallies[1]?.hits.at(-1)?.t)
  })
})

test('a session cut short can be ended as it stands', async () => {
  const user = userEvent.setup()
  const left = await playThenReload(user)
  await user.click((await offer()).getByRole('button', { name: 'End' }))
  await screen.findByRole('heading', { name: 'Table tennis' })
  const session = await getSession(left.id)
  expect(session?.endedAt).toBe(left.rallies[1]?.endedAt)
  expect(session?.live).toBeUndefined()
})

test('a session cut short can be deleted, and Undo brings it back', async () => {
  const user = userEvent.setup()
  await playThenReload(user)
  await user.click((await offer()).getByRole('button', { name: 'Delete' }))
  await screen.findByText('Session not saved: 2 rallies.')
  expect(await listSessions()).toEqual([])
  expect(screen.queryByRole('region', { name: 'Unfinished session' })).toBeNull()
  await user.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByRole('heading', { name: 'Table tennis' })
  expect(hits(await listSessions())).toEqual([[2, 3]])
})

const played = (id: string, startedAt: number): SessionRecord => ({
  id,
  sportId: 'table-tennis',
  mode: 'match',
  startedAt,
  endedAt: null,
  sensors: [],
  rallies: [{ startedAt, endedAt: startedAt, hits: [], endReason: 'manual', winner: 'A' }],
  match: {
    rules: {
      kind: 'rally',
      pointsToWin: 11,
      setsToWin: 3,
      winBy: 2,
      serve: { every: 2, deuceEvery: 1 },
    },
    firstServer: 'B',
    names: { A: 'Ana', B: 'Bob' },
  },
  live: { input: 'manual' },
})

test('a match goes on with its players and its points', async () => {
  await saveSession(played('m', 1000))
  const user = userEvent.setup()
  // As main.tsx does: its rehearsal unmount must not end the session.
  render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  await user.click(await screen.findByRole('button', { name: 'Point to Ana. Score 1' }))
  expect(screen.getByRole('button', { name: 'Point to Ana. Score 2' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Point to Bob. Score 0' })).toBeTruthy()
  await waitFor(async () => {
    const [session] = await listSessions()
    expect(session?.rallies).toHaveLength(2)
    expect(session?.endedAt).toBeNull()
  })
})

test('of two tabs that offer the same session, only one takes it up', async () => {
  await saveSession(played('m', 1000))
  const { live: _live, ...old } = played('old', 500)
  await saveSession({ ...old, endedAt: 600 })
  const user = userEvent.setup()
  const [first, second] = [render(<App />), render(<App />)]
  const button = (tab: typeof first) =>
    within(tab.container).findByRole('button', { name: 'Keep playing' })
  const [one, two] = await Promise.all([button(first), button(second)])
  await Promise.all([user.click(one), user.click(two)])
  await waitFor(async () => expect(await getSession('m')).toBeUndefined())
  await act(async () => void (await new Promise((r) => setTimeout(r, 50))))
  const sessions = await listSessions()
  expect(sessions).toHaveLength(2)
  expect(sessions.map((s) => s.rallies.length)).toEqual([1, 1])
  expect(sessions.at(-1)?.id).toBe('old')
})

test('a session another tab is playing is not offered', async () => {
  const locks = fakeLocks()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  void locks.request('tok-film:m', {}, () => new Promise(() => {}))
  await saveSession(played('m', 1000))
  await saveSession(played('older', 500))
  const user = userEvent.setup()
  render(<App />)
  await user.click((await offer()).getByRole('button', { name: 'End' }))
  await screen.findByRole('heading', { name: 'Table tennis' })
  expect((await getSession('older'))?.endedAt).toBe(500)
  expect((await getSession('m'))?.endedAt).toBeNull()
})

test('a match taken up again keeps the teams on the sides they swapped to', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /keep score/i }))
  await user.click(screen.getByRole('button', { name: /start table tennis/i }))
  const halves = () =>
    screen.getAllByRole('button', { name: /^Point to/ }).map((b) => b.getAttribute('aria-label'))
  await user.click(await screen.findByRole('button', { name: /^Point to Me/ }))
  await user.click(screen.getByRole('button', { name: 'Swap sides' }))
  await reload()
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  await screen.findByRole('button', { name: 'Swap sides' })
  expect(halves()).toEqual(['Point to You. Score 0', 'Point to Me. Score 1'])
})

test('an unfinished session tok cannot read does not stop it from opening', async () => {
  await saveSession({
    ...played('broken', 2000),
    rallies: [{ hits: 'none' }] as unknown as SessionRecord['rallies'],
  }).catch(() => {})
  await saveSession({ ...played('rules', 1500), match: {} as SessionRecord['match'] })
  await saveSession(played('fine', 1000))
  const user = userEvent.setup()
  render(<App />)
  expect(await screen.findByRole('button', { name: /start table tennis/i })).toBeTruthy()
  await user.click((await offer()).getByRole('button', { name: 'End' }))
  await waitFor(async () => expect((await getSession('fine'))?.endedAt).toBe(1000))
})

test('a backup made during a session does not offer it on the phone it is imported on', async () => {
  await saveSession(played('m', 1000))
  const file = await exportAll()
  await clearAll()
  await importAll(file)
  expect((await getSession('m'))?.live).toBeUndefined()
})

const film: VideoRef = {
  file: 'earlier-1.mp4',
  store: 'idb',
  mimeType: 'video/mp4',
  startedAt: 500,
  bytes: 5,
}

test('a film cut short ends with the last rally played before', async () => {
  const user = userEvent.setup()
  await saveSession({ ...played('m', 1000), videos: [film] })
  render(<App />)
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  await waitFor(async () =>
    expect((await listSessions())[0]?.videos).toEqual([{ ...film, endedAt: 1000 }]),
  )
})

test('the films made before a session was cut short are held while it goes on', async () => {
  const locks = fakeLocks()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  const user = userEvent.setup()
  await saveSession({ ...played('m', 1000), videos: [film] })
  render(<App />)
  await user.click((await offer()).getByRole('button', { name: 'Keep playing' }))
  await waitFor(async () =>
    expect((await locks.query()).held.map((l) => l.name)).toContain('tok-film:earlier'),
  )
})

test('a backup imported where it was made leaves the unfinished session to go on with', async () => {
  await saveSession(played('m', 1000))
  await importAll(await exportAll())
  expect(await getSession('m')).toEqual(played('m', 1000))
})
