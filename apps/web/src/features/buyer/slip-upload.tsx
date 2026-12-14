import { useState } from 'react'
import { Field } from '../../components/ui/ledger'
import { Button } from '../../components/ui/button'
import { DocumentInput } from '../../components/ui/document-input'
import { Panel } from '../../components/ui/ledger'
import type { PaymentSlip } from '../../lib/api'
import type { Currency } from '../../lib/money'
import { validateDocumentFile } from '../../lib/documents'
import type { InvoiceActions } from '../invoice/queries'
import { SlipResult } from '../invoice/slip-result'
import { amountIn, decimalAmount, parseMinorUnits } from '../../lib/money'

export function SlipUpload({ slip, currency, canUpload, actions }: {
  slip: PaymentSlip | null
  currency: Currency
  canUpload: boolean
  actions: InvoiceActions
}) {
  const [file, setFile] = useState<File>()
  const [error, setError] = useState<string>()
  const busy = actions.busy || slip?.result === 'pending'
  const correctionCurrency = slip?.amount?.currency ?? currency
  const [amount, setAmount] = useState(slip?.amount ? decimalAmount(slip.amount) : '')
  const [reference, setReference] = useState(slip?.reference ?? '')

  function upload() {
    const issue = file ? validateDocumentFile(file) : 'Choose a transfer slip.'
    setError(issue ?? undefined)
    if (file && !issue) actions.run({ type: 'upload-slip', source: { kind: 'upload', file } })
  }

  return (
    <Panel title="Transfer slip" subtitle={canUpload ? 'Upload the transfer confirmation after making the bank transfer.' : undefined}>
      {slip && <SlipResult slip={slip} />}
      {canUpload && slip?.result === 'mismatch' && correctionCurrency && (
        <form className="form-stack" onSubmit={(event) => {
          event.preventDefault()
          const minor = parseMinorUnits(amount)
          if (minor === null || minor <= 0 || !reference.trim()) { setError('Enter the amount and payment reference shown on the slip.'); return }
          actions.run({ type: 'correct-slip', amount: amountIn(correctionCurrency, minor), reference: reference.trim() })
        }}>
          <p className="muted">If the slip was read incorrectly, review these fields against the uploaded document. The lender still confirms the money arrived.</p>
          <div className="field-grid">
            <Field label={`Corrected amount (${correctionCurrency})`} name="corrected-amount" error={error}>
              <input id="corrected-amount" className="mono" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} />
            </Field>
            <Field label="Corrected payment reference" name="corrected-reference">
              <input id="corrected-reference" className="mono" value={reference} onChange={(event) => setReference(event.target.value)} />
            </Field>
          </div>
          <Button type="submit" disabled={busy}>Save corrected slip details</Button>
        </form>
      )}
      {canUpload && (
        <form className="form-stack" onSubmit={(event) => { event.preventDefault(); upload() }}>
          <DocumentInput label="Bank transfer slip" file={file} error={error}
            onFile={(next) => { setFile(next); setError(next ? validateDocumentFile(next) ?? undefined : undefined) }} />
          <div className="action-row">
            <Button type="submit" variant="primary" disabled={busy}>Upload slip</Button>
          </div>
        </form>
      )}
    </Panel>
  )
}
