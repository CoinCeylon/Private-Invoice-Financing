import { ShieldAlert } from 'lucide-react'
import type { InvoiceStatus } from '../lib/api'
import { Button } from './ui/button'

/** Shown when the Cardano registry refuses a second financing. The invoice is left exactly as it was. */
export function ChainRejection({ message, status, onDismiss }: {
  message: string
  status: InvoiceStatus
  onDismiss: () => void
}) {
  return (
    <section className="chain-rejection" role="alert" aria-label="Cardano rejected the request">
      <ShieldAlert aria-hidden="true" />
      <div className="chain-rejection-body">
        <p className="chain-rejection-kicker">Rejected by Cardano preprod</p>
        <h2>This invoice cannot be financed twice</h2>
        <p>{message}</p>
        <ul>
          <li>The registry allows an invoice to be pledged only once.</li>
          <li>No transaction was recorded and no money moved.</li>
          <li>Nothing changed in this app: the invoice is still <strong>{status}</strong>.</li>
        </ul>
        <Button onClick={onDismiss}>Dismiss</Button>
      </div>
    </section>
  )
}
