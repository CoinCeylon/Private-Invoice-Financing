import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate, useSearch } from '@tanstack/react-router'
import { ScanLine } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '../../components/ui/button'
import { DocumentInput } from '../../components/ui/document-input'
import { LedgerMessage, Notice, PageIntro, Panel } from '../../components/ui/ledger'
import { invoiceVeilApi } from '../../lib/http-api'
import { validateDocumentFile } from '../../lib/documents'
import { authApi } from '../../lib/auth-api'

export function UploadPage() {
  const { role = 'supplier' } = useSearch({ from: '__root__' })
  const navigate = useNavigate()
  const client = useQueryClient()
  const [file, setFile] = useState<File>()
  const [fileError, setFileError] = useState<string>()
  const [buyers, setBuyers] = useState<Array<{ id: string; name: string }>>([])
  const [buyerId, setBuyerId] = useState('')
  const [buyerError, setBuyerError] = useState('')
  useEffect(() => {
    authApi.buyers().then((result) => setBuyers(result.buyers)).catch((error: unknown) => {
      setBuyerError(error instanceof Error ? error.message : 'Could not load buyer organizations.')
    })
  }, [])
  const upload = useMutation({
    mutationFn: (input: { document: File; buyerId: string }) => invoiceVeilApi.uploadInvoice(role, input.document, input.buyerId),
    onSuccess: async (id) => {
      void client.invalidateQueries({ queryKey: ['invoices'] })
      toast.success('Extraction complete')
      await navigate({ to: '/invoice/$invoiceId', params: { invoiceId: id }, search: { role } })
    },
    onError: (error) => toast.error(error.message),
  })

  function submit() {
    const error = file ? validateDocumentFile(file) : 'Choose an invoice file.'
    setFileError(error ?? undefined)
    if (!buyerId) setBuyerError('Choose the buyer organization.')
    if (!error && buyerId && file) upload.mutate({ document: file, buyerId })
  }

  if (role !== 'supplier') {
    return (
      <div className="workspace-content workflow-page">
        <PageIntro title="Upload invoice" />
        <LedgerMessage title="Supplier access required" description="Switch to the supplier workspace to upload an invoice." />
        <Link to="/invoices" search={{ role }} className="text-link">Return to workspace</Link>
      </div>
    )
  }

  return (
    <div className="workspace-content workflow-page">
      <PageIntro title="Upload invoice" description="Upload an invoice issued by your organization to a buyer." />
      <div className="upload-grid">
        <Panel title="Invoice document" subtitle="Use the original invoice you issued to the buyer.">
          <form onSubmit={(event) => { event.preventDefault(); submit() }} className="form-stack">
            <DocumentInput
              label="Invoice file"
              file={file}
              onFile={(next) => { setFile(next); setFileError(next ? validateDocumentFile(next) ?? undefined : undefined) }}
              error={fileError}
            />
            <label className="field">Buyer organization
              <select value={buyerId} onChange={(event) => { setBuyerId(event.target.value); setBuyerError('') }} required>
                <option value="">Select a buyer</option>
                {buyers.map((buyer) => <option key={buyer.id} value={buyer.id}>{buyer.name}</option>)}
              </select>
              {buyerError && <span className="field-error" role="alert">{buyerError}</span>}
            </label>
            {upload.error && <Notice tone="error" title={upload.error.message} />}
            <div className="action-row">
              <Button type="submit" variant="primary" disabled={upload.isPending || !file}>
                <ScanLine aria-hidden="true" /> {upload.isPending ? 'Extracting fields…' : 'Upload and extract'}
              </Button>
            </div>
            {upload.isPending && (
              <>
                <p role="status" className="muted">Reading the invoice and checking it against the purchase order…</p>
                <div className="skeleton extraction-skeleton" aria-hidden="true" />
              </>
            )}
          </form>
        </Panel>
        <Panel title="Invoice review" className="guidance-panel">
          <p>Upload the original document. We’ll extract its details for your review before you submit it to the buyer.</p>
        </Panel>
      </div>
    </div>
  )
}
