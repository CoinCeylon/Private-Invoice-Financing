import { FileLock2, ShieldCheck } from 'lucide-react'
import { Panel } from '../../components/ui/ledger'
import type { InvoiceStatus, SupplierInvoice } from '../../lib/api'

const pledgedStatuses = new Set<InvoiceStatus>([
  'Pledged', 'Advance paid', 'Payment instructed', 'Slip uploaded', 'Paid by buyer – awaiting lender',
  'Payment confirmed', 'Late', 'Disputed', 'Balance sent', 'Closed',
])

/** Who can open the documents, and where the pledge stands, once the supplier has chosen a lender. */
export function DisclosurePanel({ invoice }: { invoice: SupplierInvoice }) {
  const { selectedLender, offers } = invoice
  if (!selectedLender) return null

  const name = invoice.selectedLenderName ?? 'Selected lender'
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
            <span>{invoice.offers.find((offer) => offer.lender === lender)?.lenderName ?? 'Other lender'}</span>
            <span className="pill pill--neutral"><FileLock2 aria-hidden="true" /> Documents sealed</span>
          </li>
        ))}
      </ul>
      <p className="muted" role="status">
        {pledged ? 'The selected lender signed the pledge and Cardano recorded it.' : 'Waiting for the selected lender to review the documents and sign the pledge.'}
      </p>
    </Panel>
  )
}
