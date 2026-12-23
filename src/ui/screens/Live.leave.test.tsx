import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { VideoRef } from '../../store/db.ts'
import { DEFAULT_CONFIG } from '../config.ts'
import type { SessionNotSaved } from '../hooks/useLiveSession.ts'

const film: VideoRef = {
  file: 's-1.mp4',
  store: 'idb',
  mimeType: 'video/mp4',
  startedAt: 1,
  bytes: 10,
}
const deleteVideo = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../record/videoStore.ts', () => ({ deleteVideo }))
vi.mock('../hooks/useCamera.ts', () => ({
  useCamera: () => ({
    video: { current: null },
    status: 'off',
    stop: async () => [film],
    markRally: () => {},
  }),
}))
// A phone whose storage is full: no session can be written.
vi.mock('../../store/db.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../store/db.ts')>()),
  savePlayed: () => Promise.reject(new DOMException('full', 'QuotaExceededError')),
}))

const { Live } = await import('./Live.tsx')

test('a session that cannot be saved on the way out keeps its film, and is handed over', async () => {
  const user = userEvent.setup()
  const onNotSaved = vi.fn<(failure: SessionNotSaved) => void>()
  const { unmount } = render(
    <Live config={{ ...DEFAULT_CONFIG, input: 'manual' }} onNotSaved={onNotSaved} />,
  )
  await user.click(await screen.findByRole('button', { name: /add a hit/i }))
  unmount()
  await waitFor(() => expect(onNotSaved).toHaveBeenCalledTimes(1))
  const { session } = onNotSaved.mock.calls[0]![0]
  expect(session.rallies).toHaveLength(1)
  expect(session.videos).toEqual([film])
  expect(deleteVideo).not.toHaveBeenCalled()
})
