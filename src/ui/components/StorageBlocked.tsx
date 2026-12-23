/** Shown instead of a blank screen when the browser gives tok no storage at all. */
export function StorageBlocked() {
  return (
    <main className="safe-x safe-top mx-auto flex w-full max-w-xl flex-1 flex-col justify-center gap-3">
      <h1 className="figures text-4xl font-extrabold">tok cannot reach its storage</h1>
      <p role="alert" className="text-chalk-dim">
        This browser blocks site data here, or its storage is full. You can still count, but
        sessions cannot be kept or shown.
      </p>
    </main>
  )
}
