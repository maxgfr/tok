/** The Web Locks tok uses (shared ones), for environments that have none. */
export function fakeLocks() {
  const held: { name: string }[] = []
  return {
    query: async () => ({ held: [...held], pending: [] }),
    request: async (name: string, _options: unknown, during: () => Promise<void>) => {
      const lock = { name }
      held.push(lock)
      await during()
      held.splice(held.indexOf(lock), 1)
    },
  }
}
