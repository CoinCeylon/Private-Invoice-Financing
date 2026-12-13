import { Check, Circle, LoaderCircle } from 'lucide-react'
import { ChainChip } from '../../components/chain-chip'
import { Button } from '../../components/ui/button'
import { Notice, Panel } from '../../components/ui/ledger'
import type { ProofStage, SupplierInvoice } from '../../lib/api'
import { formatMoney } from '../../lib/money'
import type { InvoiceActions } from '../invoice/queries'

const steps: Array<{ stage: ProofStage; label: string; description: string }> = [
  { stage: 'syncing', label: 'Prepare Midnight wallet', description: 'Connecting and syncing the wallet before proof generation.' },
  { stage: 'local', label: 'Generate local proof', description: 'Prove the amount meets the threshold.' },
  { stage: 'chain', label: 'Confirm on Midnight', description: 'Record the verified result on the network.' },
]

export function ProofPanel({ invoice, actions }: { invoice: SupplierInvoice; actions: InvoiceActions }) {
  const currentStage = invoice.proof === 'commitment' ? 'syncing' : invoice.proof
  const active = currentStage === 'complete' ? steps.length : steps.findIndex(({ stage }) => stage === currentStage)
  // The proof transaction comes from the invoice's own chain entries, not from a fixed state.
  const proofEntry = invoice.timeline.find((event) => event.kind === 'chain' && event.chain.network === 'Midnight')
  const below = invoice.fields.amount.minorUnits < invoice.proofMinimum.minorUnits

  return (
    <Panel title="Generate eligibility proof" subtitle={`Prove this invoice meets the ${formatMoney(invoice.proofMinimum)} minimum.`}>
      <ol className="proof-steps" aria-label="Proof progress">
        {steps.map(({ stage, label, description }, index) => {
          const done = active > index
          const current = active === index
          const Icon = done ? Check : current ? LoaderCircle : Circle

          return (
            <li key={stage} data-state={done ? 'complete' : current ? 'active' : 'pending'} aria-current={current ? 'step' : undefined}>
              <span className="step-indicator"><Icon aria-hidden="true" /></span>
              <div><h3>{label}</h3><p>{description}</p></div>
              <span className="step-status">{done ? 'Complete' : current ? 'In progress' : 'Pending'}</span>
            </li>
          )
        })}
      </ol>
      {proofEntry?.kind === 'chain' && <ChainChip {...proofEntry.chain} />}
      {below && <Notice tone="warning" title={`The approved amount is below the ${formatMoney(invoice.proofMinimum)} proof minimum.`} />}
      <div className="action-row">
        {invoice.status === 'Eligible' ? (
          <Button variant="primary" disabled={actions.busy} onClick={() => actions.run({ type: 'list' })}>
            {actions.busy ? 'Listing…' : 'List invoice'}
          </Button>
        ) : (
          <Button variant="primary" disabled={actions.busy || active >= 0 || below} onClick={() => actions.run({ type: 'generate-proof' })}>
            {actions.busy ? 'Starting…' : active >= 0 ? 'Generating proof…' : 'Generate proof'}
          </Button>
        )}
      </div>
    </Panel>
  )
}
