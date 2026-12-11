import { FileLock2, ShieldCheck } from 'lucide-react'
import { Button } from '../../components/ui/button'
import { Panel } from '../../components/ui/ledger'
import type { InvoiceStatus, SupplierInvoice } from '../../lib/api'
import { participants } from '../../lib/roles'
import type { InvoiceActions } from '../invoice/queries'

const pledgedStatuses = new Set<InvoiceStatus>([
  'Pledged', 'Advance paid', 'Payment instructed', 'Slip uploaded', 'Paid by buyer – awaiting lender',
  'Payment confirmed', 'Late', 'Disputed', 'Balance sent', 'Closed',
])

// The real API only refuses a second pledge on `sign-pledge`, so this demo control is for the mock.
const demoControl = import.meta.env.VITE_INVOICE_API === 'mock'

/** Who can open the documents, and where the pledge stands, once the supplier has chosen a lender. */
export function DisclosurePanel({ invoice, actions }: { invoice: SupplierInvoice; actions: InvoiceActions }) {
  const { selectedLender, offers } = invoice
  if (!selectedLender) return null

  const name = participants[selectedLender].name
  const pledged = pledgedStatuses.has(invoice.status)
  const others = offers.filter(({ lender }) => lender !== selectedLender)
  const documents = [invoice.documents.invoice, invoice.documents.purchaseOrder, invoice.documents.deliveryReceipt]

  return (
    <Panel title="Document disclosure" subtitle={`Only ${name} can open your documents. Other lenders still see just the proven minimum.`}>
      <ul className="disclosure-list" aria-label="Who can open each document">
        {documents.map(({ name: fileName }) => (
          <li key={fileName}>
            <span>{fileName}</span>
            <span className="pill pill--verified"><ShieldCheck aria-hidden="true" /> {name} only</span>
          </li>
        ))}
        {others.map(({ lender }) => (
          <li key={lender}>
            <span>{participants[lender].name}</span>
            <span className="pill pill--neutral"><FileLock2 aria-hidden="true" /> Documents sealed</span>
          </li>
        ))}
      </ul>
      <p className="muted" role="status">
        {pledged
          ? `${name} signed the pledge and Cardano recorded it. The invoice now belongs to ${name}.`
          : `Waiting for ${name} to check the documents and sign the pledge on Cardano.`}
      </p>
      {demoControl && pledged && others.length > 0 && (
        <div className="action-row">
          {others.map(({ lender }) => (
            <Button key={lender} disabled={actions.busy}
              onClick={() => actions.run({ type: 'select-offer', lender })}>
              Try financing with {participants[lender].name} too
            </Button>
          ))}
        </div>
      )}
    </Panel>
  )
}
