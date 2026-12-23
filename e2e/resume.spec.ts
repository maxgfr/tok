import { expect, test, type Page } from '@playwright/test'

/** Sessions in the store: a rally is written a moment after it ends, sooner than a player could reload. */
const stored = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('tok')
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const count = open.result.transaction('sessions').objectStore('sessions').count()
          count.onerror = () => reject(count.error)
          count.onsuccess = () => {
            open.result.close()
            resolve(count.result)
          }
        }
      }),
  )

test('a session cut short by a reload is offered back', async ({ page }, info) => {
  test.skip(info.project.name !== 'beach-rackets', 'one run is enough')
  await page.goto('./')
  await page.getByRole('button', { name: 'Beach rackets', exact: true }).click()
  await page.getByText('Manual', { exact: true }).click()
  await page.getByRole('button', { name: /^start/i }).click()
  const tap = page.getByRole('button', { name: /add a hit/i })
  for (let i = 0; i < 4; i += 1) await tap.click()
  await page.getByRole('button', { name: /end rally/i }).click()

  await expect.poll(() => stored(page)).toBe(1)
  await page.reload()
  await page.getByRole('button', { name: 'Keep playing' }).click()
  await tap.click()
  await page.getByRole('button', { name: /end rally/i }).click()
  await page.getByRole('button', { name: 'End session' }).click()
  await page.getByRole('button', { name: 'End', exact: true }).click()
  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByRole('link', { name: /^session of/i })).toHaveCount(1)
})
