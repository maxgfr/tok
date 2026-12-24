import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { App } from './App.tsx'
import { Replay } from './screens/Replay.tsx'
import { SessionDetail } from './screens/SessionDetail.tsx'

// A browser set to block site data: every open is refused, for this whole file
// (a screen closing after its test must not get in either).
beforeAll(() => {
  vi.spyOn(IDBFactory.prototype, 'open').mockImplementation(() => {
    throw new DOMException('denied', 'SecurityError')
  })
})
beforeEach(() => {
  window.location.hash = ''
})

test('with no storage at all, a rally can still be counted, and tok says it is not kept', async () => {
  const user = userEvent.setup()
  render(<App />)
  await user.click(await screen.findByRole('button', { name: /start table tennis/i }))
  await user.click(await screen.findByRole('button', { name: /add a hit/i }))
  await user.click(screen.getByRole('button', { name: /end rally/i }))
  expect((await screen.findByRole('alert')).textContent).toMatch(/could not save/i)
})

test('with no storage at all, History, a session and its replay say so instead of staying blank', async () => {
  window.location.hash = '#/history'
  const { unmount } = render(<App />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/blocks site data/i)
  unmount()
  const detail = render(<SessionDetail id="x" />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/blocks site data/i)
  detail.unmount()
  render(<Replay id="x" />)
  expect((await screen.findByRole('alert')).textContent).toMatch(/blocks site data/i)
})
