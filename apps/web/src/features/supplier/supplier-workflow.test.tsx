import { expect, it, vi } from 'vitest'
import { createMockApi } from '../../lib/mock-api'
import { offerA, sampleId } from '../../lib/mock-fixtures'
import { fakeActions, withDom } from '../../test/dom'
import type { SupplierInvoice } from '../../lib/api'

const timeout = 120_000

// Radix focus trapping hangs happy-dom, so the confirm dialog is replaced by a plain stand-in:
// the trigger plus a "confirm" button that appears once the trigger is clicked.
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

async function supplierView(id = sampleId, prepare?: (api: ReturnType<typeof createMockApi>) => Promise<void>) {
  const api = createMockApi({ latency: 0, now: () => Date.parse('2026-11-21T12:00:00Z') })
  await prepare?.(api)
  const invoice = await api.getInvoice('supplier', id)
  if (invoice?.viewer !== 'supplier') throw new Error(`Supplier fixture ${id} is missing.`)
  return invoice satisfies SupplierInvoice
}

it('draft: shows the extraction difference and sends the corrected fields for buyer review', async () => {
  // The seeded review invoice, shown as a draft: the supplier still has to check the extracted fields.
  const draft = await supplierView('INV-2026-0043')

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { SupplierWorkflow } = await import('./supplier-workflow')
    const actions = fakeActions()
    const { container } = render(<SupplierWorkflow invoice={{ ...draft, status: 'Draft' }} actions={actions} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Review extracted fields' })).toBeTruthy()
    fireEvent.change(ui.getByLabelText('Payment term in days'), { target: { value: '0' } })
    fireEvent.click(ui.getByRole('button', { name: 'Send for buyer review' }))
    await waitFor(() => expect(ui.getByText('Enter a term between 1 and 365 days.')).toBeTruthy())
    expect(actions.run).not.toHaveBeenCalled()

    fireEvent.change(ui.getByLabelText('Payment term in days'), { target: { value: '45' } })
    fireEvent.click(ui.getByRole('button', { name: 'Send for buyer review' }))
    await waitFor(() => expect(actions.run).toHaveBeenCalledTimes(1))
    expect(vi.mocked(actions.run).mock.calls[0][0]).toMatchObject({ type: 'submit-for-review', fields: { termDays: 45 } })
  })
}, timeout)

it('waiting for the buyer: no proof can be generated yet', async () => {
  const invoice = await supplierView('INV-2026-0043')

  await withDom(async ({ render, within }) => {
    const { SupplierWorkflow } = await import('./supplier-workflow')
    const { container } = render(<SupplierWorkflow invoice={invoice} actions={fakeActions()} />)
    const ui = within(container)

    expect(ui.getByText('Awaiting buyer review')).toBeTruthy()
    expect(ui.queryByRole('button', { name: /proof/i })).toBeNull()
  })
}, timeout)

it('offers received: compares net cash, marks the best value and selects a lender after confirmation', async () => {
  const invoice = await supplierView()
  expect(invoice.status).toBe('Offers received')

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { SupplierWorkflow } = await import('./supplier-workflow')
    const actions = fakeActions()
    const { container } = render(<SupplierWorkflow invoice={invoice} actions={actions} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Sealed offers' })).toBeTruthy()
    expect(ui.getByRole('heading', { name: /Lender A/ })).toBeTruthy()
    expect(ui.getByRole('heading', { name: /Lender B/ })).toBeTruthy()
    expect(ui.getAllByText('Net cash to supplier')).toHaveLength(2)
    // Lender A (75%, 2.5%) beats Lender B (70%, 3.0%), so it is the only one marked best.
    expect(ui.getAllByText('Best value')).toHaveLength(1)
    expect(within(ui.getByRole('heading', { name: /Lender A/ }).closest('article') as HTMLElement).getByText('Best value')).toBeTruthy()

    fireEvent.click(ui.getAllByRole('button', { name: 'Select offer' })[0])
    expect(actions.run).not.toHaveBeenCalled()
    fireEvent.click(await ui.findByRole('button', { name: 'Confirm selection' }))
    await waitFor(() => expect(actions.run).toHaveBeenCalledWith({ type: 'select-offer', lender: offerA.lender }))
  })
}, timeout)

it('after selection: documents are open to the chosen lender only and the second lender stays sealed', async () => {
  const invoice = await supplierView(sampleId, async (api) => {
    await api.act('supplier', sampleId, { type: 'select-offer', lender: offerA.lender })
  })

  await withDom(async ({ render, within }) => {
    const { SupplierWorkflow } = await import('./supplier-workflow')
    const { container } = render(<SupplierWorkflow invoice={invoice} actions={fakeActions()} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Document disclosure' })).toBeTruthy()
    expect(ui.getAllByText('Lender A only').length).toBeGreaterThanOrEqual(3)
    expect(ui.getByText('Documents sealed')).toBeTruthy()
    expect(ui.getByRole('status').textContent).toMatch(/Waiting for the selected lender to review the documents/)
    // Offer buttons are gone once a lender is selected.
    expect(ui.queryByRole('button', { name: 'Select offer' })).toBeNull()
  })
}, timeout)

// The demo control that asked to finance a pledged invoice again was removed with the other demo controls;
// Cardano's refusal of a second financing is covered by mock-api.test.ts and the API workflow tests.
it('after the pledge: tracks settlement and offers no way to finance the invoice again', async () => {
  const invoice = await supplierView(sampleId, async (api) => {
    await api.act('supplier', sampleId, { type: 'select-offer', lender: offerA.lender })
    await api.act(offerA.lender, sampleId, { type: 'sign-pledge' })
  })

  await withDom(async ({ render, within }) => {
    const { SupplierWorkflow } = await import('./supplier-workflow')
    const actions = fakeActions()
    const { container } = render(<SupplierWorkflow invoice={invoice} actions={actions} />)
    const ui = within(container)

    expect(ui.getByRole('heading', { name: 'Settlement tracker' })).toBeTruthy()
    expect(ui.queryByRole('button', { name: /Select offer|Try financing/ })).toBeNull()
    expect(actions.run).not.toHaveBeenCalled()
  })
}, timeout)
