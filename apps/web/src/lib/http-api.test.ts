import { afterEach, describe, expect, it, vi } from 'vitest'
import { createHttpApi } from './http-api'
import type { BuyerInvoice, InvoiceDocuments, InvoiceSummary, LedgerSnapshot, LenderInvoice } from './api'

const summary: InvoiceSummary = {
  id: 'INV-2026-0042',
  buyer: 'Market Buyer',
  supplier: 'Gampaha Packaging',
  amount: { visibility: 'visible', money: { minorUnits: 12_000_000, currency: 'LKR' } },
  currency: 'LKR',
  termDays: 45,
  status: 'Awaiting buyer review',
  provenMinimum: null,
  needsUpdate: false,
}

const fields = { invoiceNumber: 'INV-2026-0042', amount: { minorUnits: 15_000_000, currency: 'LKR' as const }, termDays: 45 }

function documents(): InvoiceDocuments {
  return {
    invoice: { name: 'scan', fields },
    purchaseOrder: { name: 'PO-7781.pdf', fields: { ...fields, invoiceNumber: 'PO-7781' } },
    deliveryReceipt: { name: 'GRN-3309.pdf', fields: { ...fields, invoiceNumber: 'GRN-3309' } },
    lowConfidence: ['amount'],
  }
}

function buyerInvoice(): BuyerInvoice {
  return {
    ...summary, viewer: 'buyer', timeline: [], dueDate: null, late: null, documents: documents(), fields,
    instruction: null, slip: null, confirmedPayment: null,
  }
}

const notFound = () => Response.json({ error: 'This invoice is unavailable.', code: 'not-found' }, { status: 404 })

type Route = (url: string, init?: RequestInit) => Response | Promise<Response>

/** Answers by URL path; every call is recorded. */
function server(routes: Record<string, Route>) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    const path = url.split('?')[0]
    const route = routes[path]
    return route ? route(url, init) : notFound()
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('http invoice api', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('lists invoices from the server for the active role', async () => {
    const fetch = server({ '/api/invoices': () => Response.json([summary]) })
    expect(await createHttpApi().listInvoices('buyer')).toEqual([summary])
    expect(fetch).toHaveBeenCalledWith('/api/invoices?role=buyer', expect.anything())
  })

  it('shows the server error message when a request fails', async () => {
    server({ '/api/invoices': () => Response.json({ error: 'Unknown role.', code: 'invalid-input' }, { status: 400 }) })
    await expect(createHttpApi().listInvoices('buyer')).rejects.toThrow('Unknown role.')
  })

  it('explains an unreachable server and lets cancelled requests stay cancelled', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    await expect(createHttpApi().listInvoices('buyer')).rejects.toThrow('could not be reached')

    const controller = new AbortController()
    controller.abort()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new DOMException('Aborted', 'AbortError') }))
    await expect(createHttpApi().listInvoices('buyer', controller.signal)).rejects.toThrow('Aborted')
  })

  it('reads the ledger snapshot and treats 404 as nothing to show', async () => {
    const snapshot: LedgerSnapshot = {
      reference: 'INV-2026-0042', supplier: null, buyer: 'Market Buyer', status: 'Listed', amount: { visibility: 'hidden' },
      provenMinimum: { minorUnits: 10_000_000, currency: 'LKR' }, termDays: 45, chain: [],
    }
    server({ '/api/ledger-snapshot': (url) => url.endsWith('role=lender-a') ? Response.json(snapshot) : notFound() })
    expect(await createHttpApi().getLedgerSnapshot('lender-a')).toEqual(snapshot)
    expect(await createHttpApi().getLedgerSnapshot('buyer')).toBeNull()
  })

  it('returns null for an invoice the role may not see, and passes the abort signal on', async () => {
    const fetch = server({})
    const controller = new AbortController()
    expect(await createHttpApi().getInvoice('lender-b', 'INV-2026-0042', controller.signal)).toBeNull()
    expect(fetch).toHaveBeenCalledWith('/api/invoices/INV-2026-0042?role=lender-b',
      expect.objectContaining({ signal: controller.signal }))
  })

  it('attaches stored documents to the previews, downloading each only once', async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    const fetch = server({
      '/api/invoices/INV-2026-0042': () => Response.json(buyerInvoice()),
      '/api/invoices/INV-2026-0042/documents/invoice': () => new Response(png, { headers: { 'Content-Type': 'image/png' } }),
    })
    const api = createHttpApi()

    const first = await api.getInvoice('buyer', 'INV-2026-0042') as BuyerInvoice
    const file = first.documents.invoice.file
    expect(file?.name).toBe('scan.png')
    expect(file?.type).toBe('image/png')
    expect(new Uint8Array(await file!.arrayBuffer())).toEqual(png)
    expect(first.documents.purchaseOrder.file).toBeUndefined()

    const second = await api.getInvoice('buyer', 'INV-2026-0042') as BuyerInvoice
    expect(second.documents.invoice.file).toBe(file)
    const downloads = fetch.mock.calls.filter(([url]) => String(url).includes('/documents/'))
    expect(downloads.map(([url]) => String(url))).toEqual([
      '/api/invoices/INV-2026-0042/documents/invoice?role=buyer',
      '/api/invoices/INV-2026-0042/documents/purchase-order?role=buyer',
      '/api/invoices/INV-2026-0042/documents/delivery-receipt?role=buyer',
    ])
  })

  it('downloads documents only for a lender that the API gave financing details', async () => {
    const lender: LenderInvoice = {
      ...summary, viewer: 'lender-b', timeline: [], dueDate: null, late: null, amount: { visibility: 'hidden' },
      supplier: null, trackRecord: { invoicesPaid: 6, onTimeBps: 6667, averageDaysLate: 1, defaults: 0 },
      ownOffer: null, canQuote: true, financing: null,
    }
    const fetch = server({ '/api/invoices/INV-2026-0042': () => Response.json(lender) })
    expect(await createHttpApi().getInvoice('lender-b', 'INV-2026-0042')).toEqual(lender)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('uploads an invoice as multipart and returns the new reference', async () => {
    let body: FormData | undefined
    const fetch = server({
      '/api/invoices': (_url, init) => {
        body = init?.body as FormData
        return Response.json({ id: 'INV-2026-0101' }, { status: 201 })
      },
    })
    const file = new File(['%PDF-1.4'], 'invoice.pdf', { type: 'application/pdf' })
    expect(await createHttpApi().uploadInvoice('supplier', file)).toBe('INV-2026-0101')
    expect(fetch).toHaveBeenCalledWith('/api/invoices?role=supplier', expect.objectContaining({ method: 'POST' }))
    const sent = body?.get('file')
    expect(sent instanceof File && sent.name).toBe('invoice.pdf')

    expect(await createHttpApi().uploadInvoice('supplier')).toBe('INV-2026-0101')
    expect(body?.has('file')).toBe(false)
  })

  it('sends actions as JSON and slip files as multipart with the action alongside', async () => {
    const sent: Array<{ url: string; init?: RequestInit }> = []
    server({
      '/api/invoices/INV-2026-0042/actions': (url, init) => {
        sent.push({ url, init })
        return new Response(null, { status: 204 })
      },
    })
    const api = createHttpApi()
    await api.act('lender-a', 'INV-2026-0042', { type: 'quote', terms: { advanceBps: 7500, feeBps: 250, recourseBps: 5000 } })
    expect(sent[0].url).toBe('/api/invoices/INV-2026-0042/actions?role=lender-a')
    expect(JSON.parse(sent[0].init?.body as string)).toEqual({
      type: 'quote', terms: { advanceBps: 7500, feeBps: 250, recourseBps: 5000 },
    })
    expect(sent[0].init?.headers).toMatchObject({ 'Content-Type': 'application/json' })

    const slip = new File(['png'], 'transfer.png', { type: 'image/png' })
    await api.act('buyer', 'INV-2026-0042', { type: 'upload-slip', source: { kind: 'upload', file: slip } })
    const form = sent[1].init?.body as FormData
    expect(JSON.parse(form.get('action') as string)).toEqual({ type: 'upload-slip', source: { kind: 'upload' } })
    expect((form.get('file') as File).name).toBe('transfer.png')

    await api.act('buyer', 'INV-2026-0042', { type: 'upload-slip', source: { kind: 'demo', matches: true } })
    expect(JSON.parse(sent[2].init?.body as string)).toEqual({ type: 'upload-slip', source: { kind: 'demo', matches: true } })
  })

  it('rejects an action with the server message, as the mock does', async () => {
    server({
      '/api/invoices/INV-2026-0042/actions': () => Response.json(
        { error: 'Cardano rejected the pledge because this invoice is already financed.', code: 'already-financed' },
        { status: 409 },
      ),
    })
    await expect(createHttpApi().act('lender-b', 'INV-2026-0042', { type: 'sign-pledge' }))
      .rejects.toThrow('Cardano rejected the pledge because this invoice is already financed.')
  })
})
