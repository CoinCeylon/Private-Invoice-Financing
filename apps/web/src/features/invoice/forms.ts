import { z } from 'zod'
import { isInvoiceAmountAllowed } from '@invoice-veil/shared'
import { amountIn } from '../../lib/money'
import { parseMinorUnits } from '../../lib/money'

export const positiveAmount = z.string().refine((value) => {
  const minor = parseMinorUnits(value)
  return minor !== null && minor > 0
}, 'Enter a positive amount with up to two decimal places.')

export function invoiceAmount(currency: 'LKR' | 'USD') {
  return positiveAmount.refine((value) => {
    const minor = parseMinorUnits(value)
    return minor !== null && isInvoiceAmountAllowed(amountIn(currency, minor))
  }, currency === 'LKR'
    ? 'Enter an invoice amount from LKR 5,000.00 to LKR 100,000,000.00.'
    : 'Enter a positive amount with up to two decimal places.')
}

export const rate = z.string().refine((value) => {
  const bps = parseMinorUnits(value)
  return bps !== null && bps <= 10_000
}, 'Enter a percentage from 0 to 100 with up to two decimal places.')
