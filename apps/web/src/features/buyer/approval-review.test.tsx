import { expect, it } from 'vitest'
import { createMockApi } from '../../lib/mock-api'
import { fakeActions, withDom } from '../../test/dom'

const timeout = 120_000

async function reviewInvoice() {
  const api = createMockApi({ latency: 0, now: () => Date.parse('2026-11-21T12:00:00Z') })
  const invoice = await api.getInvoice('buyer', 'INV-2026-0043')
  if (invoice?.viewer !== 'buyer') throw new Error('Buyer fixture is missing.')
  return invoice
}

it('flags an invoice total that differs from the purchase order and can correct it', async () => {
  const invoice = await reviewInvoice()

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { BuyerWorkflow } = await import('./buyer-workflow')
    const actions = fakeActions()
    const { container } = render(<BuyerWorkflow invoice={invoice} actions={actions} />)
    const ui = within(container)

    expect(ui.getByText('Invoice total differs from supporting documents')).toBeTruthy()
    const amount = ui.getByLabelText('Approved amount in LKR') as HTMLInputElement
    expect(amount.value).toBe('150000.00')
    fireEvent.click(ui.getByRole('button', { name: 'Use purchase order amount' }))
    await waitFor(() => expect(amount.value).toBe('120000.00'))
  })
}, timeout)

it('will not sign until the late-payment terms are accepted, then approves the corrected amount', async () => {
  const invoice = await reviewInvoice()

  await withDom(async ({ render, within, fireEvent, waitFor }) => {
    const { BuyerWorkflow } = await import('./buyer-workflow')
    const actions = fakeActions()
    const { container } = render(<BuyerWorkflow invoice={invoice} actions={actions} />)
    const ui = within(container)

    fireEvent.click(ui.getByRole('button', { name: 'Use purchase order amount' }))
    fireEvent.click(ui.getByRole('button', { name: 'Approve and sign' }))
    await waitFor(() => expect(ui.getByText('Accept the terms to sign.')).toBeTruthy())
    expect(actions.run).not.toHaveBeenCalled()

    fireEvent.click(ui.getByLabelText('I accept the late-payment terms'))
    fireEvent.click(ui.getByRole('button', { name: 'Approve and sign' }))
    await waitFor(() => expect(actions.run).toHaveBeenCalledTimes(1))
    expect(actions.run).toHaveBeenCalledWith({
      type: 'approve',
      amount: { minorUnits: 12_000_000, currency: 'LKR' },
      acceptedTerms: true,
    })
  })
}, timeout)
