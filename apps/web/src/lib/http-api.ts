import { routes } from '@invoice-veil/shared'
import type { DocumentKind } from '@invoice-veil/shared'
import type {
  InvoiceAction, InvoiceDetail, InvoiceDocuments, InvoiceFields, InvoiceSummary, InvoiceVeilApi, LedgerSnapshot,
} from './api'
import type { Role } from './roles'

/** Previews that can carry the stored file, and the document route kind for each. */
const previewKinds = [
  ['invoice', 'invoice'],
  ['purchaseOrder', 'purchase-order'],
  ['deliveryReceipt', 'delivery-receipt'],
] as const satisfies ReadonlyArray<readonly [Exclude<keyof InvoiceDocuments, 'lowConfidence'>, DocumentKind]>

const imageExtensions: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' }

const unreachable = 'The invoice service could not be reached. Check that the API is running.'

/** Errors are JSON `{ error, code }` (docs/interfaces.md § 6); `error` is written for the user. */
async function errorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null)
  return body && typeof body === 'object' && 'error' in body && typeof body.error === 'string'
    ? body.error
    : `The server answered ${response.status}.`
}

async function ok(response: Response): Promise<Response> {
  if (!response.ok) throw new Error(await errorMessage(response))
  return response
}

/** The API answers 404 for "missing" and "not visible to this role" alike; the screens treat both as null. */
async function okOrNull(response: Response): Promise<Response | null> {
  return response.status === 404 ? null : ok(response)
}

/** The screens decide between an image and a PDF preview by the file name. */
function previewName(name: string, type: string): string {
  const extension = imageExtensions[type]
  if (extension && !/\.(png|jpe?g|webp)$/i.test(name)) return `${name}${extension}`
  if (type === 'application/pdf' && !/\.pdf$/i.test(name)) return `${name}.pdf`
  return name
}

function slipUpload(file: File): FormData {
  const form = new FormData()
  // The action goes as JSON without the File; the bytes travel as the `file` field.
  form.append('action', JSON.stringify({ type: 'upload-slip', source: { kind: 'upload' } }))
  form.append('file', file, file.name)
  return form
}

/**
 * InvoiceVeilApi over HTTP (routes in packages/shared/src/http.ts). Every request names the acting role.
 * Stored documents are downloaded once per role and attached to the previews, so the screens can show them.
 */
export function createHttpApi(baseUrl = '/api'): InvoiceVeilApi {
  const files = new Map<string, Promise<File | null>>()

  async function request(path: string, role: Role, init: RequestInit = {}): Promise<Response> {
    const url = `${baseUrl}${path}?role=${encodeURIComponent(role)}`
    try {
      return await fetch(url, { ...init, headers: { Accept: 'application/json', ...init.headers } })
    } catch (error) {
      if (init.signal?.aborted) throw error
      throw new Error(unreachable, { cause: error })
    }
  }

  async function download(role: Role, id: string, kind: DocumentKind, name: string): Promise<File | null> {
    const response = await okOrNull(await request(routes.document(id, kind), role))
    if (!response) return null
    const blob = await response.blob()
    const type = blob.type || response.headers.get('Content-Type') || ''
    return new File([blob], previewName(name, type), { type })
  }

  function documentFile(role: Role, id: string, kind: DocumentKind, name: string): Promise<File | null> {
    const key = [role, id, kind, name].join('|')
    const cached = files.get(key)
    if (cached) return cached
    const file = download(role, id, kind, name).catch(() => {
      // Not remembered, so the next refresh tries again; the screen shows the extracted fields meanwhile.
      files.delete(key)
      return null
    })
    files.set(key, file)
    return file
  }

  async function attachFiles(role: Role, id: string, documents: InvoiceDocuments): Promise<void> {
    await Promise.all(previewKinds.map(async ([preview, kind]) => {
      const file = await documentFile(role, id, kind, documents[preview].name)
      if (file) documents[preview].file = file
    }))
  }

  return {
    async getLedgerSnapshot(role, signal) {
      const response = await okOrNull(await request(routes.ledgerSnapshot, role, { signal }))
      return response ? response.json() as Promise<LedgerSnapshot> : null
    },
    async listInvoices(role, signal) {
      const response = await ok(await request(routes.invoices, role, { signal }))
      return response.json() as Promise<InvoiceSummary[]>
    },
    async getInvoice(role, id, signal) {
      const response = await okOrNull(await request(routes.invoice(id), role, { signal }))
      if (!response) return null
      const invoice = await response.json() as InvoiceDetail
      const documents = invoice.viewer === 'supplier' || invoice.viewer === 'buyer'
        ? invoice.documents
        : invoice.financing?.documents
      if (documents) await attachFiles(role, id, documents)
      return invoice
    },
    async uploadInvoice(role, file, buyerId) {
      const body = new FormData()
      if (file) body.append('file', file, file.name)
      if (buyerId) body.append('buyerId', buyerId)
      const response = await ok(await request(routes.invoices, role, { method: 'POST', body }))
      const { id } = await response.json() as { id: string }
      return id
    },
    async deleteInvoice(role, id) {
      await ok(await request(routes.deleteInvoice(id), role, { method: 'DELETE' }))
    },
    async rerunInvoiceExtraction(role, id) {
      const response = await ok(await request(routes.rerunInvoiceExtraction(id), role, { method: 'POST' }))
      return response.json() as Promise<InvoiceFields>
    },
    async act(role, id, action: InvoiceAction) {
      const init: RequestInit = action.type === 'upload-slip' && action.source.kind === 'upload'
        ? { method: 'POST', body: slipUpload(action.source.file) }
        : { method: 'POST', body: JSON.stringify(action), headers: { 'Content-Type': 'application/json' } }
      await ok(await request(routes.actions(id), role, init))
    },
  }
}

// The application always uses its authenticated API; mock-api remains test-only.
export const invoiceVeilApi: InvoiceVeilApi = createHttpApi()
