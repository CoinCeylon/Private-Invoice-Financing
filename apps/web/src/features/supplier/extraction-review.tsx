import { zodResolver } from '@hookform/resolvers/zod'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useForm } from 'react-hook-form'
import { z } from 'zod'
import { toast } from 'sonner'
import { Button } from '../../components/ui/button'
import { Field, Notice, Panel } from '../../components/ui/ledger'
import { amountIn, decimalAmount, formatMoney, parseMinorUnits } from '../../lib/money'
import { isInvoiceAmountAllowed } from '@invoice-veil/shared'
import type { SupplierInvoice } from '../../lib/api'
import { invoiceVeilApi } from '../../lib/http-api'
import { Document } from '../invoice/documents'
import { positiveAmount } from '../invoice/forms'
import type { InvoiceActions } from '../invoice/queries'

const schema = z.object({
  invoiceNumber: z.string().trim().min(1, 'Enter the invoice number.').max(50),
  amount: positiveAmount,
  currency: z.enum(['LKR', 'USD']),
  term: z.string().refine((value) => /^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 365,
    'Enter a term between 1 and 365 days.'),
}).superRefine(({ amount, currency }, context) => {
  const minor = parseMinorUnits(amount)
  if (minor !== null && !isInvoiceAmountAllowed(amountIn(currency, minor))) {
    context.addIssue({ code: 'custom', path: ['amount'], message: 'Enter an invoice amount from LKR 5,000.00 to LKR 100,000,000.00.' })
  }
})

export function ExtractionReview({ invoice, actions }: { invoice: SupplierInvoice; actions: InvoiceActions }) {
  const { fields, documents } = invoice
  const client = useQueryClient()
  const { register, handleSubmit, reset, formState: { errors } } = useForm<z.infer<typeof schema>>({
    resolver: zodResolver(schema),
    defaultValues: {
      invoiceNumber: fields.invoiceNumber,
      amount: decimalAmount(fields.amount),
      currency: fields.amount.currency,
      term: String(fields.termDays),
    },
  })
  const rerun = useMutation({
    mutationFn: () => invoiceVeilApi.rerunInvoiceExtraction('supplier', invoice.id),
    onSuccess: async (result) => {
      reset({
        invoiceNumber: result.invoiceNumber,
        amount: decimalAmount(result.amount),
        currency: result.amount.currency,
        term: String(result.termDays),
      })
      await Promise.all([
        client.invalidateQueries({ queryKey: ['invoice', invoice.id] }),
        client.invalidateQueries({ queryKey: ['invoices'] }),
      ])
      toast.success('Invoice extraction finished. Review the fields before sending.')
    },
    onError: (error) => toast.error(error.message),
  })

  const extracted = documents.invoice.fields.amount
  const expected = documents.purchaseOrder.fields.amount
  const difference = Math.abs(extracted.minorUnits - expected.minorUnits)

  return (
    <Panel title="Review extracted fields" subtitle="Check the extracted fields before sending the invoice to the buyer.">
      {difference > 0 && extracted.currency === expected.currency && (
        <Notice tone="warning" title={`${formatMoney(amountIn(expected.currency, difference))} difference`}>
          The extracted invoice total differs from the purchase order total of <span className="mono">{formatMoney(expected)}</span>.
        </Notice>
      )}
      <div className="review-grid">
        <Document document={documents.invoice} title="Invoice" supplier={invoice.supplier ?? 'Supplier'} buyer={invoice.buyer} />
        <div>
          <form className="form-stack" noValidate onSubmit={handleSubmit((value) => actions.run({
            type: 'submit-for-review',
            fields: {
              invoiceNumber: value.invoiceNumber,
              amount: amountIn(value.currency, parseMinorUnits(value.amount) ?? 0),
              termDays: Number(value.term),
            },
          }))}>
            <Field label="Invoice number" name="invoice-number" error={errors.invoiceNumber?.message}>
              <input id="invoice-number" aria-invalid={Boolean(errors.invoiceNumber)} aria-describedby={errors.invoiceNumber ? 'invoice-number-error' : undefined} {...register('invoiceNumber')} />
            </Field>
            <div className="field-grid">
              <Field label="Currency" name="invoice-currency" error={errors.currency?.message}>
                <select id="invoice-currency" {...register('currency')}><option>LKR</option><option>USD</option></select>
              </Field>
              <div className={documents.lowConfidence.includes('amount') ? 'low-confidence' : undefined}>
                <Field label="Invoice amount" name="invoice-amount" error={errors.amount?.message}
                  hint={`LKR invoices: ${formatMoney(amountIn('LKR', 500_000))} to ${formatMoney(amountIn('LKR', 10_000_000_000))}${documents.lowConfidence.includes('amount') ? ' · Low confidence' : ''}`}>
                  <input id="invoice-amount" inputMode="decimal" className="mono" aria-invalid={Boolean(errors.amount)}
                    aria-describedby={errors.amount ? 'invoice-amount-error' : 'invoice-amount-hint'}
                    {...register('amount')} />
                </Field>
              </div>
            </div>
            <Field label="Payment term in days" name="invoice-term" error={errors.term?.message}>
              <input id="invoice-term" inputMode="numeric" aria-invalid={Boolean(errors.term)} aria-describedby={errors.term ? 'invoice-term-error' : undefined} {...register('term')} />
            </Field>
            <div className="action-row">
              <Button type="button" disabled={actions.busy || rerun.isPending} onClick={() => rerun.mutate()}>
                {rerun.isPending ? 'Running extraction…' : 'Run extraction again'}
              </Button>
              <Button variant="primary" type="submit" disabled={actions.busy || rerun.isPending}>
                {actions.busy ? 'Sending…' : 'Send for buyer review'}
              </Button>
            </div>
          </form>
          <p className="muted">Running extraction again replaces the values in this form. Check and correct them before sending.</p>
        </div>
      </div>
    </Panel>
  )
}
