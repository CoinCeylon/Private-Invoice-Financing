import { expect, it, vi } from 'vitest'
import type { LenderInvoice } from '../../lib/api'
import { createMockApi } from '../../lib/mock-api'
import { offerA, sampleId } from '../../lib/mock-fixtures'
import type { LenderRole } from '../../lib/roles'
import { fakeActions, withDom } from '../../test/dom'

const timeout = 120_000

// Radix focus trapping hangs happy-dom, so the confirm dialog is replaced by a plain stand-in.
vi.mock('../../components/ui/confirm-dialog', async () => {
  const { cloneElement, useState } = await import('react')
  return {
    ConfirmDialog: ({ trigger, confirm, onConfirm }: { trigger: React.ReactElement<{ onClick?: () => void }>; confirm: string; onConfirm: () => void }) => {
      const [open, setOpen] = useState(false)
      return (
        <>
          {cloneElement(trigger, { onClick: () => setOpen(true) })}
          {open && <button onClick={onConfirm}>{confirm}</button>}
        </>
      )
    },
  }
})

async function lenderView(role: LenderRole, steps: (api: ReturnType<typeof createMockApi>, tick: (ms: number) => void) => Promise<void> = async () => {}) {
  let time = Date.parse('2026-11-21T12:00:00Z')
  const api = createMockApi({ latency: 0, now: () => time })
  await steps(api, (ms) => { time += ms })
  const invoice = await api.getInvoice(role, sampleId)
  if (invoice?.viewer !== role) throw new Error('Lender fixture is missing.')
  return invoice satisfies LenderInvoice
}

it('listed invoice: the lender sees the proven minimum and track record, never the documents', async () => {
  const invoice = await lenderView('lender-b')

  await withDom(async ({ render, within }) => {
    const { LenderWorkflow } = await import('./lender-workflow')
    const { container } = render(<LenderWorkflow invoice={invoice} actions={fakeActions()} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Sealed quote' })).toBeTruthy()
    expect(ui.queryByRole('heading', { name: 'Financing review' })).toBeNull()
    expect(container.textContent).not.toMatch(/purchase-order|delivery-receipt|invoice-\w+\.pdf/i)
    // Lender B must not see Lender A's quote (75% advance, 2.5% fee).
    expect(container.textContent).not.toMatch(/Lender A|75\.?0*%|2\.50?%/)
  })
}, timeout)

it('quote form: rejects bad percentages, then sends a sealed quote in basis points', async () => {
  const invoice = await lenderView('lender-b')

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { LenderWorkflow } = await import('./lender-workflow')
    const actions = fakeActions()
    const { container } = render(<LenderWorkflow invoice={{ ...invoice, ownOffer: null }} actions={actions} />)
    const ui = within(container)
    const send = () => fireEvent.click(ui.getByRole('button', { name: 'Send sealed quote' }))
    const type = (label: string, value: string) => fireEvent.change(ui.getByLabelText(label), { target: { value } })

    send()
    await waitFor(() => expect(ui.getAllByText(/Enter a percentage from 0 to 100/).length).toBeGreaterThan(0))

    type('Advance (%)', '90')
    type('Fee (%)', '20')
    send()
    await waitFor(() => expect(ui.getByText('Advance and fee together cannot exceed 100%.')).toBeTruthy())
    expect(actions.run).not.toHaveBeenCalled()

    type('Advance (%)', '75')
    type('Fee (%)', '2.5')
    send()
    await waitFor(() => expect(actions.run).toHaveBeenCalledTimes(1))
    expect(actions.run).toHaveBeenCalledWith({ type: 'quote', terms: { advanceBps: 7500, feeBps: 250, recourseBps: 5000 } })
  })
}, timeout)

it('not selected: the losing lender is told, and the documents stay sealed', async () => {
  const invoice = await lenderView('lender-b', async (api) => {
    await api.act('supplier', sampleId, { type: 'select-offer', lender: offerA.lender })
  })

  await withDom(async ({ render, within }) => {
    const { LenderWorkflow } = await import('./lender-workflow')
    const { container } = render(<LenderWorkflow invoice={invoice} actions={fakeActions()} />)
    const ui = within(container)

    expect(ui.getByText('Your quote was not selected')).toBeTruthy()
    expect(ui.queryByRole('heading', { name: 'Financing review' })).toBeNull()
    expect(ui.queryByRole('button', { name: 'Send sealed quote' })).toBeNull()
  })
}, timeout)

it('selected lender: reads the documents and signs the pledge only after confirming', async () => {
  const invoice = await lenderView('lender-a', async (api) => {
    await api.act('supplier', sampleId, { type: 'select-offer', lender: offerA.lender })
  })

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { LenderWorkflow } = await import('./lender-workflow')
    const actions = fakeActions()
    const { container } = render(<LenderWorkflow invoice={invoice} actions={actions} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Financing review' })).toBeTruthy()
    expect(ui.getByText(/Platform fee paid by lender/)).toBeTruthy()

    const sign = ui.getByRole('button', { name: 'Sign pledge' })
    expect(sign.hasAttribute('disabled')).toBe(false)
    fireEvent.click(sign)
    expect(actions.run).not.toHaveBeenCalled()
    fireEvent.click(await ui.findByRole('button', { name: 'Sign and submit pledge' }))
    await waitFor(() => expect(actions.run).toHaveBeenCalledWith({ type: 'sign-pledge' }))
  })
}, timeout)

it('pledged: the advance can be recorded only once Cardano has confirmed the pledge', async () => {
  const pledging = async (api: ReturnType<typeof createMockApi>) => {
    await api.act('supplier', sampleId, { type: 'select-offer', lender: offerA.lender })
    await api.act(offerA.lender, sampleId, { type: 'sign-pledge' })
  }
  const pending = await lenderView('lender-a', pledging)
  const confirmed = await lenderView('lender-a', async (api, tick) => {
    await pledging(api)
    tick(3100)
  })

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { LenderWorkflow } = await import('./lender-workflow')

    const first = render(<LenderWorkflow invoice={pending} actions={fakeActions()} />)
    const waiting = within(first.container).getByRole('button', { name: 'Waiting for Cardano confirmation…' })
    expect(waiting.hasAttribute('disabled')).toBe(true)
    first.unmount()

    const actions = fakeActions()
    const second = render(<LenderWorkflow invoice={confirmed} actions={actions} />)
    fireEvent.click(within(second.container).getByRole('button', { name: 'Record advance sent' }))
    await waitFor(() => expect(actions.run).toHaveBeenCalledWith({ type: 'send-advance' }))
  })
}, timeout)
