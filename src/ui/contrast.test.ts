// @vitest-environment node
import { readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

const css = readFileSync('src/ui/index.css', 'utf8')
const luminance = (name: string): number => {
  const hex = new RegExp(`--color-${name}: #([0-9a-f]{6})`).exec(css)![1]!
  const [r, g, b] = [0, 2, 4].map((i) => {
    const v = Number.parseInt(hex.slice(i, i + 2), 16) / 255
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

test('the faintest text (the bottom nav) is readable on the board and on its panels', () => {
  for (const ground of ['slate', 'slate-2']) {
    const ratio = (luminance('chalk-faint') + 0.05) / (luminance(ground) + 0.05)
    expect(ratio).toBeGreaterThanOrEqual(4.5)
  }
})
