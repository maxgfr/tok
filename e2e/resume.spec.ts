import { expect, test } from '@playwright/test'

test('a session cut short by a reload is offered back', async ({ page }, info) => {
  test.skip(info.project.name !== 'beach-rackets', 'one run is enough')
  await page.goto('./')
  await page.getByRole('button', { name: 'Beach rackets', exact: true }).click()
  await page.getByText('Manual', { exact: true }).click()
  await page.getByRole('button', { name: /^start/i }).click()
  const tap = page.getByRole('button', { name: /add a hit/i })
  for (let i = 0; i < 4; i += 1) await tap.click()
  await page.getByRole('button', { name: /end rally/i }).click()

  await page.reload()
  await page.getByRole('button', { name: 'Keep playing' }).click()
  await tap.click()
  await page.getByRole('button', { name: /end rally/i }).click()
  await page.getByRole('button', { name: 'End session' }).click()
  await page.getByRole('button', { name: 'End', exact: true }).click()
  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByRole('link', { name: /^session of/i })).toHaveCount(1)
})
