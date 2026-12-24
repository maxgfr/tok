import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, test, vi } from 'vitest'
import { clearSelfNoise, isSelfNoise } from '../device/selfNoise.ts'
import {
  clearAll,
  getVideoBlob,
  listSessions,
  putVideoBlob,
  saveSession,
  setSetting,
} from '../store/db.ts'
import { fakeLocks } from '../test/locks.ts'
import { App } from './App.tsx'

beforeEach(async () => {
  await clearAll()
  window.location.hash = ''
})

test('home offers table tennis and beach rackets first', async () => {
  render(<App />)
  const buttons = await screen.findAllByRole('button', { pressed: false })
  const names = buttons.map((b) => b.textContent)
  expect(names.slice(0, 1)).toEqual(['Beach rackets'])
  expect(screen.getByRole('button', { pressed: true }).textContent).toBe('Table tennis')
})

test('taps count hits in a rally and the session is saved when it ends', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(tapZone)
  expect(screen.getByRole('button', { name: /current rally: 3/i })).toBeTruthy()

  await user.click(screen.getByRole('button', { name: /end rally/i }))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(
    within(screen.getByRole('group', { name: /end session/i })).getByRole('button', {
      name: 'End',
    }),
  )

  await screen.findByRole('heading', { name: 'Table tennis' })
  const sessions = await listSessions()
  expect(sessions).toHaveLength(1)
  expect(sessions[0]?.rallies[0]?.hits).toHaveLength(3)
})

test('during a session, a finger on the screen is not heard as a hit', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  clearSelfNoise()
  const at = Date.now()
  await user.click(tapZone)
  expect(isSelfNoise(at + 100, 'audio')).toBe(true)
  expect(isSelfNoise(at + 100, 'motion')).toBe(true)
})

test('in pocket mode, a touch on the screen does not blind the sensors', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: 'Lock the screen' }))
  const pocket = await screen.findByLabelText(/pocket mode/i)
  clearSelfNoise()
  const at = Date.now()
  await user.pointer({ keys: '[MouseLeft]', target: pocket })
  expect(isSelfNoise(at + 100, 'audio')).toBe(false)
  expect(isSelfNoise(at + 100, 'motion')).toBe(false)
})

test('restart puts the rally back at 0 and records nothing', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /^manual$/i }))
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /restart/i }))
  expect(screen.getByRole('button', { name: /current rally: 0/i })).toBeTruthy()
  expect(screen.getByRole('button', { name: /restart/i })).toHaveProperty('disabled', true)

  act(() => {
    window.location.hash = '#/history'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  await screen.findByRole('heading', { name: 'Nothing on the board yet' })
  expect(await listSessions()).toEqual([])
})

test('opening the live screen with no session set up lands on setup, with the app nav', async () => {
  window.location.hash = '#/live'
  render(<App />)
  expect(await screen.findByRole('navigation', { name: 'Main' })).toBeTruthy()
  expect(await screen.findByRole('button', { name: /start table tennis/i })).toBeTruthy()
  await waitFor(() => expect(window.location.hash).toBe('#/'))
})

test('the counting mode can be switched mid-session without losing the rally', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: 'Counting by hand. Switch to Auto' }))
  expect(
    screen.getByRole('button', { name: 'Counting with sensors. Switch to Manual' }),
  ).toBeTruthy()
  expect(screen.getByRole('button', { name: /current rally: 2/i })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Lock the screen' })).toBeTruthy()
})

test('a rally session ends on its own after the set number of rallies', async () => {
  await setSetting('rallyLimit:table-tennis', 2)
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  expect(await screen.findByText(/0\/2/)).toBeTruthy()
  for (let rally = 0; rally < 2; rally += 1) {
    await user.click(tapZone)
    await user.click(tapZone)
    await user.click(screen.getByRole('button', { name: /end rally/i }))
  }
  await screen.findByRole('heading', { name: 'Table tennis' }, { timeout: 4000 })
  const [session] = await listSessions()
  expect(session?.rallies).toHaveLength(2)
  expect(session?.endedAt).not.toBeNull()
})

test('a session can be ended without saving it', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  // The finished rally was already saved, as every rally is.
  await waitFor(async () => expect(await listSessions()).toHaveLength(1))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(
    within(screen.getByRole('group', { name: /end session/i })).getByRole('button', {
      name: "Don't save",
    }),
  )
  await screen.findByRole('button', { name: /start table tennis/i })
  await waitFor(async () => expect(await listSessions()).toEqual([]))
})

test('match mode gives points to the tapped side', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /keep score/i }))
  await user.click(screen.getByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: /point to me/i }))
  await user.click(screen.getByRole('button', { name: /point to me/i }))
  await user.click(screen.getByRole('button', { name: /point to you/i }))
  expect(screen.getByRole('button', { name: /point to me\. score 2/i })).toBeTruthy()
  expect(screen.getByRole('button', { name: /point to you\. score 1/i })).toBeTruthy()
})

test('leaving the live screen without ending still closes the session', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /^manual$/i }))
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  // Back gesture / another tab: the route simply changes.
  act(() => {
    window.location.hash = '#/history'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  await waitFor(async () => {
    const [session] = await listSessions()
    expect(session?.endedAt).not.toBeNull()
  })
})

test('after ending, going Forward onto the live screen does not start another session', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /^manual$/i }))
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: /add a hit/i }))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(
    within(screen.getByRole('group', { name: /end session/i })).getByRole('button', {
      name: 'End',
    }),
  )
  await screen.findByRole('heading', { name: 'Table tennis' })
  act(() => {
    window.location.hash = '#/live'
  })
  await screen.findByRole('button', { name: /start table tennis/i })
  expect(screen.queryByRole('button', { name: /add a hit/i })).toBeNull()
  expect(await listSessions()).toHaveLength(1)
})

test('after ending, Back does not reopen the live screen', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /^manual$/i }))
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: /add a hit/i }))
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  const before = window.history.length
  await user.click(
    within(screen.getByRole('group', { name: /end session/i })).getByRole('button', {
      name: 'End',
    }),
  )
  await screen.findByRole('heading', { name: 'Table tennis' })
  expect(window.history.length).toBe(before)
})

test('a rally restarted by mistake comes back', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  for (let i = 0; i < 3; i += 1) await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /restart/i }))
  await user.click(screen.getByRole('button', { name: 'Back to 3' }))
  expect(screen.getByRole('button', { name: /current rally: 3/i })).toBeTruthy()
})

test('a session ended with "Don\'t save" by mistake comes back with Undo', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  await user.click(tapZone)
  await user.click(tapZone)
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(screen.getByRole('button', { name: "Don't save" }))
  await screen.findByText('Session not saved: 1 rally.')
  expect(await listSessions()).toEqual([])
  await user.click(screen.getByRole('button', { name: 'Undo' }))
  await screen.findByRole('heading', { name: 'Table tennis' })
  expect((await listSessions()).map((s) => s.rallies[0]?.hits.length)).toEqual([2])
})

test('while a session can be brought back, no other tab may clean its film away', async () => {
  const locks = fakeLocks()
  Object.defineProperty(navigator, 'locks', { configurable: true, value: locks })
  const held = async () => (await locks.query()).held.map((l) => l.name)
  try {
    const user = userEvent.setup()
    render(<App />)
    await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
    await user.click(await screen.findByRole('button', { name: /add a hit/i }))
    await user.click(screen.getByRole('button', { name: /end session/i }))
    await user.click(screen.getByRole('button', { name: "Don't save" }))
    await screen.findByText(/session not saved/i)
    // The live screen is gone: it is the offer that holds it.
    await waitFor(async () => expect(await held()).toHaveLength(1))
    expect((await held())[0]).toMatch(/^tok-film:/)
    await user.click(screen.getByRole('link', { name: 'History' }))
    await waitFor(async () => expect(await held()).toEqual([]))
  } finally {
    Reflect.deleteProperty(navigator, 'locks')
  }
})

test('the offer to bring a session back goes with the setup screen', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: /add a hit/i }))
  await user.click(screen.getByRole('button', { name: /end session/i }))
  await user.click(screen.getByRole('button', { name: "Don't save" }))
  await screen.findByText(/session not saved/i)
  await user.click(screen.getByRole('link', { name: 'History' }))
  await screen.findByRole('heading', { name: 'Nothing on the board yet' })
  await user.click(screen.getByRole('link', { name: 'Play' }))
  await screen.findByRole('button', { name: /start table tennis/i })
  expect(screen.queryByText(/session not saved/i)).toBeNull()
})

test('a side left without a name still has one in the match', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /keep score/i }))
  await user.clear(screen.getByLabelText('Side A'))
  await user.clear(screen.getByLabelText('Side B'))
  await user.type(screen.getByLabelText('Side B'), '  ')
  await user.click(screen.getByRole('button', { name: /start table tennis/i }))
  expect(await screen.findByRole('button', { name: 'Point to A. Score 0' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Point to B. Score 0' })).toBeTruthy()
})

test('swapping sides turns the board and leaves each team its points', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('radio', { name: /keep score/i }))
  await user.type(await screen.findByLabelText('Side A'), '{Control>}a{/Control}Ana')
  await user.type(screen.getByLabelText('Side B'), '{Control>}a{/Control}Bob')
  await user.click(screen.getByRole('button', { name: /start table tennis/i }))
  const halves = () =>
    screen.getAllByRole('button', { name: /^Point to/ }).map((b) => b.getAttribute('aria-label'))
  await user.click(await screen.findByRole('button', { name: /^Point to Ana/ }))
  expect(halves()).toEqual(['Point to Ana. Score 1', 'Point to Bob. Score 0'])

  await user.click(screen.getByRole('button', { name: 'Swap sides' }))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Swap sides')
  await user.click(screen.getByRole('button', { name: /^Point to Ana/ }))
  expect(halves()).toEqual(['Point to Bob. Score 0', 'Point to Ana. Score 2'])
})

test('asking to end the session, then playing on, keeps the keyboard where it was', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: 'End session' }))
  expect(document.activeElement?.textContent).toBe('Keep playing')
  await user.keyboard('{Enter}')
  expect(document.activeElement?.getAttribute('aria-label')).toBe('End session')
})

test('a correction being typed does not follow to the next session opened', async () => {
  const played = (id: string, count: number) => ({
    id,
    sportId: 'table-tennis' as const,
    mode: 'rally' as const,
    startedAt: 1000,
    endedAt: 2000,
    sensors: [],
    rallies: [{ startedAt: 1000, endedAt: 2000, hits: [], endReason: 'manual' as const, count }],
    match: null,
  })
  await saveSession(played('a', 10))
  await saveSession(played('b', 3))
  const user = userEvent.setup()
  window.location.hash = '#/history/a'
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Correct rally 1' }))
  act(() => {
    window.location.hash = '#/history/b'
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  })
  await screen.findByRole('cell', { name: '3' })
  expect(screen.queryByRole('spinbutton')).toBeNull()
})

test('a session left while the storage is full waits for another try', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  const tapZone = await screen.findByRole('button', { name: /add a hit/i })
  for (let i = 0; i < 3; i += 1) await user.click(tapZone)

  const put = IDBObjectStore.prototype.put
  const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function (
    this: IDBObjectStore,
    value: unknown,
    key?: IDBValidKey,
  ) {
    if (this.name === 'sessions') throw new DOMException('full', 'QuotaExceededError')
    return put.call(this, value, key)
  })
  try {
    // Left without End: the screen that could say it is gone.
    act(() => {
      window.location.hash = '#/history'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    const notice = await screen.findByRole('alert')
    expect(notice.textContent).toBe(
      'Your last session could not be saved: 1 rally. Storage may be full.',
    )
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText(/still not saved/i)
  } finally {
    full.mockRestore()
  }
  await user.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('heading', { name: 'Table tennis' })
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  const [session] = await listSessions()
  expect(session?.rallies[0]?.hits).toHaveLength(3)
  expect(session?.endedAt).not.toBeNull()
})

test('a session given up while the storage is full keeps the film of what was saved', async () => {
  const film = {
    file: 'x-1.mp4',
    store: 'idb' as const,
    mimeType: 'video/mp4',
    startedAt: 1,
    bytes: 5,
  }
  await saveSession({
    id: 'x',
    sportId: 'table-tennis',
    mode: 'rally',
    startedAt: 1000,
    endedAt: null,
    sensors: [],
    rallies: [{ startedAt: 1000, endedAt: 2000, hits: [], endReason: 'manual', count: 4 }],
    match: null,
    videos: [film],
    live: { input: 'manual' },
  })
  await putVideoBlob(film.file, new Blob(['video']))
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: 'Keep playing' }))
  await screen.findByRole('button', { name: /add a hit/i })
  await waitFor(async () => expect((await listSessions())[0]?.live).toBeDefined())

  const full = vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(() => {
    throw new DOMException('full', 'QuotaExceededError')
  })
  try {
    act(() => {
      window.location.hash = '#/history'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    await user.click(await screen.findByRole('button', { name: 'Forget it' }))
  } finally {
    full.mockRestore()
  }
  await new Promise((r) => setTimeout(r, 100))
  expect((await listSessions())[0]?.videos?.[0]?.file).toBe(film.file)
  expect(await getVideoBlob(film.file)).toBeDefined()
})
