import { Activity, ArrowRight, Building2, FileText, Layers, LockKeyhole, ShieldCheck, Users } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '../components/ui/button'
import { authApi } from '../lib/auth-api'
import type { Account, ManagementSummary } from '../lib/auth-api'

interface ManagementDashboardProps {
  account: Account
  onSignedOut: () => void
}

const roleName = (role: string) => role[0] + role.slice(1).toLowerCase()
const statusName = (status: string) => status.replaceAll('_', ' ').toLowerCase().replace(/^./, (first) => first.toUpperCase())

function money(amountMinor: string, currency: string) {
  const amount = BigInt(amountMinor)
  const absolute = amount < 0n ? -amount : amount
  return `${currency} ${amount < 0n ? '-' : ''}${new Intl.NumberFormat('en-US').format(absolute / 100n)}.${(absolute % 100n).toString().padStart(2, '0')}`
}

export function ManagementDashboard({ account, onSignedOut }: ManagementDashboardProps) {
  const isAdmin = account.role === 'ADMIN'
  const [summary, setSummary] = useState<ManagementSummary | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [manager, setManager] = useState({ name: '', email: '', password: '' })

  useEffect(() => {
    let active = true
    Promise.all([authApi.summary(), authApi.accounts()]).then(([nextSummary, result]) => {
      if (!active) return
      setSummary(nextSummary)
      setAccounts(result.accounts)
    }).catch((reason: unknown) => {
      if (active) setError(reason instanceof Error ? reason.message : 'Could not load the dashboard.')
    })
    return () => { active = false }
  }, [])

  async function refresh() {
    setError('')
    const [nextSummary, result] = await Promise.all([authApi.summary(), authApi.accounts()])
    setSummary(nextSummary)
    setAccounts(result.accounts)
  }

  async function changeStatus(target: Account, status: 'ACTIVE' | 'SUSPENDED') {
    setError('')
    setBusyId(target.id)
    try {
      await authApi.setStatus(target.id, status)
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update the account.')
    } finally {
      setBusyId(null)
    }
  }

  async function addManager(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setBusyId('manager')
    try {
      await authApi.createManager(manager)
      setManager({ name: '', email: '', password: '' })
      await refresh()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create manager.')
    } finally {
      setBusyId(null)
    }
  }

  async function signOut() {
    await authApi.logout().catch(() => undefined)
    onSignedOut()
  }

  const pending = accounts.filter((item) => item.role === 'SUPPLIER' && item.status === 'PENDING')
  const invoiceTotals = summary?.invoices.groups.reduce<Record<string, bigint>>((totals, group) => {
    totals[group.currency] = (totals[group.currency] ?? 0n) + BigInt(group.amountMinor)
    return totals
  }, {}) ?? {}

  return <main className="management-page">
    <div className="management-shell">
      <header className="management-header">
        <div className="management-brand"><span className="auth-brand-mark"><Layers aria-hidden="true" /></span><span>invoice<span>veil</span></span></div>
        <div className="management-header-actions"><Button variant="outline" onClick={() => void refresh().catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'Could not refresh the dashboard.'))}>Refresh</Button>
          <Button variant="outline" onClick={() => void signOut()}>Sign out <ArrowRight aria-hidden="true" /></Button></div>
      </header>
      <section className="management-intro">
        <p className="eyebrow">{isAdmin ? 'Platform oversight' : 'Workspace operations'}</p>
        <h1>{isAdmin ? 'Super admin dashboard' : 'Manager dashboard'}</h1>
        <p>{isAdmin ? 'A complete view of the network, with manager and account controls.' : 'Monitor the network and keep organization accounts moving.'}</p>
        <span>Signed in as {account.name} · {account.email}</span>
      </section>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {!summary ? !error && <p className="management-loading" role="status">Loading application summary…</p> : <>
        <section className="management-metrics" aria-label="Application totals">
          <article><span><Building2 aria-hidden="true" /> Organizations</span><strong>{summary.organizations.total}</strong><small>Suppliers, buyers and lenders</small></article>
          <article><span><Users aria-hidden="true" /> Accounts</span><strong>{summary.accounts.total}</strong><small>{summary.accounts.active} active · {summary.accounts.suspended} suspended</small></article>
          <article><span><ShieldCheck aria-hidden="true" /> Awaiting approval</span><strong>{summary.accounts.pending}</strong><small>Supplier accounts to review</small></article>
          <article><span><FileText aria-hidden="true" /> Invoices</span><strong>{summary.invoices.total}</strong><small>{summary.offers} offers · {summary.documents} documents</small></article>
        </section>
        <div className="management-grid">
          <section className="management-panel">
            <div className="management-panel-heading"><div><p className="eyebrow">Network</p><h2>Organizations & accounts</h2></div><Users aria-hidden="true" /></div>
            <div className="management-breakdown">
              {(['SUPPLIER', 'BUYER', 'LENDER'] as const).map((role) => <div key={role}><span>{roleName(role)} organizations</span><strong>{summary.organizations.byRole.find((group) => group.role === role)?.count ?? 0}</strong></div>)}
              {(['ADMIN', 'MANAGER', 'SUPPLIER', 'BUYER', 'LENDER'] as const).map((role) => <div key={role}><span>{roleName(role)} accounts</span><strong>{summary.accounts.byRole.filter((group) => group.role === role).reduce((total, group) => total + group.count, 0)}</strong></div>)}
            </div>
          </section>
          <section className="management-panel">
            <div className="management-panel-heading"><div><p className="eyebrow">Finance workflow</p><h2>Invoice pipeline</h2></div><Activity aria-hidden="true" /></div>
            <div className="management-breakdown">
              {summary.invoices.groups.length ? summary.invoices.groups.map((group) => <div key={`${group.status}-${group.currency}`}><span>{statusName(group.status)} · {group.currency}</span><strong>{group.count}</strong></div>) : <p className="management-empty">No invoices yet.</p>}
            </div>
            <div className="management-totals"><span>Invoice value</span>{Object.entries(invoiceTotals).length ? Object.entries(invoiceTotals).map(([currency, value]) => <strong key={currency}>{money(value.toString(), currency)}</strong>) : <strong>—</strong>}</div>
            <div className="management-totals"><span>Payments recorded</span><strong>{summary.payments.total}</strong></div>
            {summary.payments.groups.map((group) => <div className="management-totals" key={`${group.kind}-${group.currency}`}><span>{statusName(group.kind)} · {group.count}</span><strong>{money(group.amountMinor, group.currency)}</strong></div>)}
          </section>
        </div>
        <section className="management-panel management-queue">
          <div className="management-panel-heading"><div><p className="eyebrow">Action queue</p><h2>Supplier approvals</h2></div><ShieldCheck aria-hidden="true" /></div>
          {pending.length ? pending.map((item) => <div className="account-row" key={item.id}><div><strong>{item.organization?.name ?? item.name}</strong><span>{item.name} · {item.email}</span></div><Button disabled={busyId === item.id} onClick={() => void changeStatus(item, 'ACTIVE')}>Approve supplier</Button></div>) : <p className="management-empty">No supplier accounts are waiting for approval.</p>}
        </section>
        {isAdmin && <section className="management-panel management-manager-form">
          <div className="management-panel-heading"><div><p className="eyebrow">Super admin tools</p><h2>Create a manager</h2></div><LockKeyhole aria-hidden="true" /></div>
          <form className="auth-inline-form" onSubmit={(event) => void addManager(event)}>
            <label>Name<input required maxLength={120} value={manager.name} onChange={(event) => setManager({ ...manager, name: event.target.value })} /></label>
            <label>Email<input required type="email" value={manager.email} onChange={(event) => setManager({ ...manager, email: event.target.value })} /></label>
            <label>Temporary password<input required minLength={12} type="password" value={manager.password} onChange={(event) => setManager({ ...manager, password: event.target.value })} /></label>
            <Button type="submit" disabled={busyId === 'manager'}>Create manager</Button>
          </form>
        </section>}
        <section className="management-panel">
          <div className="management-panel-heading"><div><p className="eyebrow">Account controls</p><h2>{isAdmin ? 'All accounts' : 'Organization accounts'}</h2></div><Users aria-hidden="true" /></div>
          {accounts.length ? <div className="account-table">{accounts.map((item) => <article className="account-row" key={item.id}>
            <div><strong>{item.organization?.name ?? item.name}</strong><span>{item.name} · {item.email} · {roleName(item.role)} · {statusName(item.status)}</span></div>
            <div className="account-actions">{(item.role === 'SUPPLIER' || item.role === 'BUYER' || item.role === 'LENDER' || (isAdmin && item.role === 'MANAGER')) && <Button variant="outline" disabled={busyId === item.id} onClick={() => void changeStatus(item, item.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED')}>{item.status === 'SUSPENDED' ? 'Restore' : 'Restrict'}</Button>}</div>
          </article>)}</div> : <p className="management-empty">No accounts to show yet.</p>}
        </section>
        <section className="management-panel">
          <div className="management-panel-heading"><div><p className="eyebrow">Latest activity</p><h2>Recent invoices</h2></div><FileText aria-hidden="true" /></div>
          {summary.recentInvoices.length ? <div className="account-table">{summary.recentInvoices.map((invoice) => <article className="account-row" key={invoice.id}><div><strong>{invoice.reference} · {statusName(invoice.status)}</strong><span>{invoice.supplier} → {invoice.buyer} · {new Date(invoice.createdAt).toLocaleDateString()}</span></div><strong>{money(invoice.amountMinor, invoice.currency)}</strong></article>)}</div> : <p className="management-empty">No invoices have been created yet.</p>}
        </section>
      </>}
    </div>
  </main>
}
