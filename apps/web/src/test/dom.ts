import { vi } from 'vitest'
import type { InvoiceActions } from '../features/invoice/queries'

type Testing = typeof import('@testing-library/react/pure')

/** Fake `InvoiceActions` for component tests: `run` is a spy, nothing is sent anywhere. */
export function fakeActions(overrides: Partial<InvoiceActions> = {}): InvoiceActions {
  return {
    run: vi.fn(), busy: false, error: undefined, rejection: undefined, dismissRejection: vi.fn(),
    ...overrides,
  }
}

/**
 * Runs `test` inside a happy-dom window. The DOM is created inside the test (not in a vitest
 * environment) so its cold start does not block the worker handshake, and it is torn down afterwards.
 */
export async function withDom(test: (testing: Testing) => Promise<void>): Promise<void> {
  const { Window } = await import('happy-dom')
  const window = new Window()
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', window.document)
  vi.stubGlobal('getComputedStyle', window.getComputedStyle.bind(window))
  vi.stubGlobal('requestAnimationFrame', window.requestAnimationFrame.bind(window))
  vi.stubGlobal('cancelAnimationFrame', window.cancelAnimationFrame.bind(window))
  for (const name of ['HTMLElement', 'Element', 'Node'] as const) vi.stubGlobal(name, window[name])
  try {
    const testing = await import('@testing-library/react/pure')
    try {
      await test(testing)
    } finally {
      testing.cleanup()
      // Let React's scheduler finish its last tick while the window still exists.
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  } finally {
    vi.unstubAllGlobals()
    window.close()
  }
}
