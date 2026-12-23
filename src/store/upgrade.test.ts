import 'fake-indexeddb/auto'
import { openDB } from 'idb'
import { expect, test } from 'vitest'
import { setSetting } from './db.ts'

test('an old tab left open does not keep a newer version from opening the store', async () => {
  await setSetting('goal:tennis', 1)
  const opened = await Promise.race([
    openDB('tok', 99).then((d) => {
      d.close()
      return true
    }),
    new Promise((resolve) => setTimeout(() => resolve(false), 500)),
  ])
  expect(opened).toBe(true)
})
