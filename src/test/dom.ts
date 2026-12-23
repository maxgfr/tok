import { vi } from 'vitest'

// jsdom ships none of the browser APIs the runtime touches. They are mocked
// here once; the engine never imports them, so tests stay deterministic.
window.matchMedia ??= ((query: string) => ({
  matches: false,
  media: query,
  onchange: null,
  addEventListener: () => {},
  removeEventListener: () => {},
  addListener: () => {},
  removeListener: () => {},
  dispatchEvent: () => false,
})) as typeof window.matchMedia

if (!('randomUUID' in crypto)) {
  Object.defineProperty(crypto, 'randomUUID', {
    value: vi.fn(() => '00000000-0000-4000-8000-000000000000'),
  })
}

// -- Web Audio ---------------------------------------------------------------
// The cheapest context that answers the runtime's questions: it starts
// "running" and its nodes are no-ops.
class MockAudioContext {
  currentTime = 0
  state = 'running'

  async resume(): Promise<void> {
    this.state = 'running'
  }

  async suspend(): Promise<void> {
    this.state = 'suspended'
  }

  createOscillator(): OscillatorNode {
    return {
      type: 'sine',
      frequency: { value: 0 },
      connect: () => {},
      start: () => {},
      stop: () => {},
    } as unknown as OscillatorNode
  }

  createGain(): GainNode {
    const node = {
      gain: { setValueAtTime: () => {}, linearRampToValueAtTime: () => {} },
      connect: () => {},
    }
    return node as unknown as GainNode
  }

  get destination(): AudioDestinationNode {
    return {} as AudioDestinationNode
  }
}

globalThis.AudioContext ??= MockAudioContext as unknown as typeof AudioContext

// -- Notifications -----------------------------------------------------------
class MockNotification extends EventTarget {
  static permission: NotificationPermission = 'default'

  static async requestPermission(): Promise<NotificationPermission> {
    return MockNotification.permission
  }

  title: string

  constructor(title: string, _options?: NotificationOptions) {
    super()
    this.title = title
  }
}

globalThis.Notification ??= MockNotification as unknown as typeof Notification

// -- Wake Lock ---------------------------------------------------------------
Object.defineProperty(navigator, 'wakeLock', {
  value: {
    request: vi.fn(async () => ({
      release: async () => {},
      addEventListener: () => {},
    })),
  },
  configurable: true,
})

// -- requestAnimationFrame ---------------------------------------------------
// jsdom only has rAF in "visual" mode; the stopwatch tenths need it.
if (typeof window.requestAnimationFrame !== 'function') {
  window.requestAnimationFrame = (callback: FrameRequestCallback): number =>
    window.setTimeout(() => callback(performance.now()), 16)
  window.cancelAnimationFrame = (handle: number): void => window.clearTimeout(handle)
}

// -- Broadcast channel -------------------------------------------------------
// jsdom has none, and Node's own builds its events from Node's Event class, not
// the page's: messages between the channels of one page are enough here.
const channels = new Set<TestChannel>()

class TestChannel {
  onmessage: ((event: { data: unknown }) => void) | null = null
  name: string

  constructor(name: string) {
    this.name = name
    channels.add(this)
  }

  postMessage(data: unknown): void {
    const others = [...channels].filter((c) => c !== this && c.name === this.name)
    for (const channel of others) {
      setTimeout(() => channels.has(channel) && channel.onmessage?.({ data }), 0)
    }
  }

  close(): void {
    channels.delete(this)
  }
}

globalThis.BroadcastChannel = TestChannel as unknown as typeof BroadcastChannel
