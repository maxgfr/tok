import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { clearAll, exportAll, getSetting, setSetting } from '../../store/db.ts'
import { download } from '../download.ts'
import { Settings } from './Settings.tsx'

vi.mock('../download.ts', () => ({ download: vi.fn() }))

beforeEach(async () => {
  await clearAll()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('a goal is saved for the chosen sport', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  await user.selectOptions(screen.getByLabelText('Sport'), 'beach-rackets')
  await user.type(screen.getByLabelText('Goal in one rally'), '100')
  await expect.poll(() => getSetting('goal:beach-rackets', 0)).toBe(100)
})

test('the earbuds clicker can be switched on', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  const toggle = await screen.findByRole('checkbox', { name: /earbuds as a clicker/i })
  await expect.poll(() => (toggle as HTMLInputElement).disabled).toBe(false)
  await user.click(toggle)
  await expect.poll(() => getSetting('remote', false)).toBe(true)
})

test('without an on-device voice, spoken calls stay off', async () => {
  render(<Settings />)
  const toggle = await screen.findByRole('checkbox', { name: /call it out loud/i })
  expect((toggle as HTMLInputElement).disabled).toBe(true)
})

test('the microphone can be chosen, once its name is known', async () => {
  let allowed = false
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      enumerateDevices: async () => [
        { kind: 'audioinput', deviceId: 'built-in', label: allowed ? 'iPhone Microphone' : '' },
        { kind: 'audioinput', deviceId: 'headset', label: allowed ? 'AirPods' : '' },
      ],
      getUserMedia: async () => {
        allowed = true
        return { getTracks: () => [] }
      },
    },
  })
  const user = userEvent.setup()
  render(<Settings />)
  await user.click(await screen.findByRole('button', { name: 'Show microphone names' }))
  await user.selectOptions(await screen.findByLabelText('Microphone'), 'AirPods')
  await expect.poll(() => getSetting('micDevice', '')).toBe('headset')
})

test('after Delete everything, the screen shows the defaults again', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  const sounds = await screen.findByRole('checkbox', { name: /^sounds/i })
  await expect.poll(() => (sounds as HTMLInputElement).disabled).toBe(false)
  await user.click(sounds)
  await expect.poll(() => getSetting('sounds', true)).toBe(false)
  await user.click(screen.getByRole('button', { name: /delete everything/i }))
  await user.click(screen.getByRole('button', { name: /delete all sessions/i }))
  await screen.findByText(/everything is wiped/i)
  await expect
    .poll(() => (screen.getByRole('checkbox', { name: /^sounds/i }) as HTMLInputElement).checked)
    .toBe(true)
})

test('sounds are on until turned off', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  const toggle = await screen.findByRole('checkbox', { name: /^sounds/i })
  await expect.poll(() => (toggle as HTMLInputElement).checked).toBe(true)
  await user.click(toggle)
  await expect.poll(() => getSetting('sounds', true)).toBe(false)
})

test('each sport starts at its recommended automatic end, and can be changed on its own', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  const sportSelect = await screen.findByLabelText('Sport')
  await user.selectOptions(sportSelect, 'beach-rackets')
  const select = screen.getByLabelText('End a rally on its own') as HTMLSelectElement
  await expect.poll(() => select.value).toBe('2.5')
  expect(select.selectedOptions[0]?.textContent).toMatch(/recommended/i)

  await user.selectOptions(select, '0')
  await expect.poll(() => getSetting('autoEnd:beach-rackets', -1)).toBe(0)
  expect(await getSetting('autoEnd:table-tennis', -1)).toBe(-1)
})

test('a sport with no known rhythm has no limit by default', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  await user.selectOptions(await screen.findByLabelText('Sport'), 'custom')
  const select = screen.getByLabelText('End a rally on its own') as HTMLSelectElement
  await expect.poll(() => select.value).toBe('0')
  expect(select.selectedOptions[0]?.textContent).toMatch(/no limit.*recommended/i)
})

test("a sport's match rules start official, can be changed, and Reset brings them back", async () => {
  const user = userEvent.setup()
  render(<Settings />)
  await user.selectOptions(await screen.findByLabelText('Sport'), 'table-tennis')
  const points = (await screen.findByLabelText('Points to win a set')) as HTMLSelectElement
  await expect.poll(() => points.value).toBe('11')
  await user.selectOptions(points, '21')
  await expect.poll(() => getSetting('rules:table-tennis', {})).toEqual({ pointsToWin: 21 })

  await user.selectOptions(screen.getByLabelText('Rallies per session'), '10')
  await expect.poll(() => getSetting('rallyLimit:table-tennis', 0)).toBe(10)

  await user.click(screen.getByRole('button', { name: 'Reset Table tennis to defaults' }))
  await expect.poll(() => points.value).toBe('11')
  await expect.poll(() => getSetting('rules:table-tennis', null)).toBeNull()
  expect((screen.getByLabelText('Rallies per session') as HTMLSelectElement).value).toBe('0')
})

test('tennis rules are games and sets', async () => {
  const user = userEvent.setup()
  render(<Settings />)
  await user.selectOptions(await screen.findByLabelText('Sport'), 'tennis')
  expect(((await screen.findByLabelText('Games per set')) as HTMLSelectElement).value).toBe('6')
  expect(screen.queryByLabelText('Points to win a set')).toBeNull()
})

test('an import made by mistake can be undone, even after leaving Settings', async () => {
  await setSetting('goal:tennis', 80)
  const backup = { ...(await exportAll()), settings: { 'goal:tennis': 5 } }
  const user = userEvent.setup()
  const { container, unmount } = render(<Settings />)
  await user.upload(
    container.querySelector<HTMLInputElement>('input[type=file]')!,
    new File([JSON.stringify(backup)], 'tok-backup.json', { type: 'application/json' }),
  )
  await screen.findByText('Restored 0 sessions.')
  expect(await getSetting('goal:tennis', 0)).toBe(5)
  unmount()

  render(<Settings />)
  await user.click(screen.getByRole('button', { name: 'Undo the import' }))
  await screen.findByText(/import undone/i)
  expect(await getSetting('goal:tennis', 0)).toBe(80)
  expect(screen.queryByRole('button', { name: 'Undo the import' })).toBeNull()
})

test("the export is named after the player's own day, not London's", async () => {
  // 20:30 in Los Angeles is already tomorrow in UTC.
  vi.spyOn(Date.prototype, 'toISOString').mockReturnValue('2026-11-13T04:30:00.000Z')
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 10, 12, 20, 30) })
  const user = userEvent.setup()
  render(<Settings />)
  await user.click(screen.getByRole('button', { name: 'Export' }))
  await screen.findByText(/to a file/i)
  expect(vi.mocked(download).mock.lastCall?.[1]).toBe('tok-backup-2026-11-12.json')
})
