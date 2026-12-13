import { Activity, ArrowRight, Building2, Check, FileText, Layers, LockKeyhole, ShieldCheck, Users, X } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '../components/ui/button'
import { authApi } from '../lib/auth-api'
import type { Account, AccountRole, ManagementSummary } from '../lib/auth-api'
import { useLightTheme } from '../lib/use-light-theme'

interface ManagementDashboardProps {
  account: Account
  onSignedOut: () => void
}

type Tab = 'overview' | 'approvals' | 'accounts' | 'invoices' | 'managers'
type OrganizationRole = 'SUPPLIER' | 'BUYER' | 'LENDER'

const organizationRoles: OrganizationRole[] = ['SUPPLIER', 'BUYER', 'LENDER']
const roleName = (role: string) => role[0] + role.slice(1).toLowerCase()
const statusName = (status: string) => status.replaceAll('_', ' ').toLowerCase().replace(/^./, (first) => first.toUpperCase())

// What a manager checks before approving each kind of account. Lender payout details are never shown here:
// they stay encrypted and only reach the buyer's payment instruction.
const approvalHint: Record<OrganizationRole, string> = {
  SUPPLIER: 'Can upload invoices and sell them to lenders.',
  BUYER: 'Approves invoices; its approval registers them on Cardano.',
  LENDER: 'Can quote and fund invoices; has given payout details.',
}

export function ManagementDashboard({ account, onSignedOut }: ManagementDashboardProps) {
  useLightTheme()
  const isAdmin = account.role === 'ADMIN'
  const [tab, setTab] = useState<Tab>('overview')
  const [summary, setSummary] = useState<ManagementSummary | null>(null)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [roleFilter, setRoleFilter] = useState<AccountRole | 'ALL'>('ALL')
  const [manager, setManager] = useState({ name: '', email: '', password: '' })

  const load = useCallback(async () => {
    const [nextSummary, result] = await Promise.all([authApi.summary(), authApi.accounts()])
    setSummary(nextSummary)
    setAccounts(result.accounts)
  }, [])

  const fail = (reason: unknown, fallback: string) => setError(reason instanceof Error ? reason.message : fallback)

  useEffect(() => {
    let active = true
    Promise.all([authApi.summary(), authApi.accounts()]).then(([nextSummary, result]) => {
      if (!active) return
      setSummary(nextSummary)
      setAccounts(result.accounts)
    }).catch((reason: unknown) => { if (active) fail(reason, 'Could not load the dashboard.') })
    return () => { active = false }
  }, [])

  async function run(id: string, action: () => Promise<string | void>, failure: string) {
    setError('')
    setNotice('')
    setBusyId(id)
    try {
      const message = await action()
      await load()
      if (message) setNotice(message)
    } catch (reason) {
      fail(reason, failure)
    } finally {
      setBusyId(null)
    }
  }

  const decide = (target: Account, status: 'ACTIVE' | 'SUSPENDED') => run(target.id, async () => {
    await authApi.setStatus(target.id, status)
    const who = target.organization?.name ?? target.name
    return status === 'ACTIVE' ? `${who} is approved.` : `${who} is restricted.`
  }, 'Could not update the account.')

  const approveAll = () => run('all', async () => {
    const { approved } = await authApi.approvePending()
    return approved ? `Approved ${approved} account${approved === 1 ? '' : 's'}.` : 'Nothing was waiting for approval.'
  }, 'Could not approve the accounts.')

  const addManager = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    return run('manager', async () => {
      await authApi.createManager(manager)
      setManager({ name: '', email: '', password: '' })
      return `Manager account created for ${manager.email}.`
    }, 'Could not create manager.')
  }

  async function signOut() {
    await authApi.logout().catch(() => undefined)
    onSignedOut()
  }

  const pending = accounts.filter((item) => item.status === 'PENDING')
  const managers = accounts.filter((item) => item.role === 'MANAGER')
  const people = accounts.filter((item) => roleFilter === 'ALL' || item.role === roleFilter)
  const tabs: Array<{ id: Tab; label: string; count?: number }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'approvals', label: 'Approvals', count: pending.length },
    { id: 'accounts', label: 'Accounts' },
    { id: 'invoices', label: 'Invoices' },
    ...(isAdmin ? [{ id: 'managers' as const, label: 'Managers' }] : []),
  ]
  const canRestrict = (item: Account) => organizationRoles.includes(item.role as OrganizationRole) || (isAdmin && item.role === 'MANAGER')

  const accountRow = (item: Account) => <article className="account-row" key={item.id}>
    <div>
      <strong>{item.organization?.name ?? item.name}</strong>
      <span>{item.name} · {item.email} · {roleName(item.role)} · <b className={`status-pill status-pill--${item.status.toLowerCase()}`}>{statusName(item.status)}</b></span>
      {item.status === 'PENDING' && organizationRoles.includes(item.role as OrganizationRole) && <span>{approvalHint[item.role as OrganizationRole]}</span>}
    </div>
    <div className="account-actions">
      {item.status === 'PENDING' ? <>
        <Button disabled={busyId === item.id} onClick={() => void decide(item, 'ACTIVE')}><Check aria-hidden="true" /> Approve</Button>
        <Button variant="outline" disabled={busyId === item.id} onClick={() => void decide(item, 'SUSPENDED')}><X aria-hidden="true" /> Reject</Button>
      </> : canRestrict(item) && <Button variant="outline" disabled={busyId === item.id} onClick={() => void decide(item, item.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED')}>
        {item.status === 'SUSPENDED' ? 'Restore' : 'Restrict'}
      </Button>}
    </div>
  </article>

  return <main className="management-page">
    <div className="management-shell">
      <header className="management-header">
        <div className="management-brand"><span className="auth-brand-mark"><Layers aria-hidden="true" /></span><span>invoice<span>veil</span></span></div>
        <div className="management-header-actions">
          <Button variant="outline" onClick={() => void load().catch((reason: unknown) => fail(reason, 'Could not refresh the dashboard.'))}>Refresh</Button>
          <Button variant="outline" onClick={() => void signOut()}>Sign out <ArrowRight aria-hidden="true" /></Button>
        </div>
      </header>
      <section className="management-intro">
        <p className="eyebrow">{isAdmin ? 'Platform oversight' : 'Workspace operations'}</p>
        <h1>{isAdmin ? 'Super admin dashboard' : 'Manager dashboard'}</h1>
        <p>{isAdmin
          ? 'Approve any organization, oversee the whole network and manage the managers.'
          : 'Approve organizations, keep accounts moving and watch the network.'}</p>
        <span>Signed in as {account.name} · {account.email}</span>
      </section>
      <nav className="management-tabs" aria-label="Dashboard sections">
        {tabs.map((item) => <button key={item.id} type="button" aria-current={tab === item.id ? 'page' : undefined} onClick={() => setTab(item.id)}>
          {item.label}{item.count ? <span className="management-badge">{item.count}</span> : null}
        </button>)}
      </nav>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {notice && <p className="auth-notice" role="status">{notice}</p>}
      {!summary ? !error && <p className="management-loading" role="status">Loading application summary…</p> : <>
        {tab === 'overview' && <>
          <section className="management-metrics" aria-label="Application totals">
            <article><span><Building2 aria-hidden="true" /> Organizations</span><strong>{summary.organizations.total}</strong><small>Suppliers, buyers and lenders</small></article>
            <article><span><Users aria-hidden="true" /> Accounts</span><strong>{summary.accounts.total}</strong><small>{summary.accounts.active} active · {summary.accounts.suspended} suspended</small></article>
            <article><span><ShieldCheck aria-hidden="true" /> Awaiting approval</span><strong>{summary.accounts.pending}</strong><small>Suppliers, buyers and lenders</small></article>
            <article><span><FileText aria-hidden="true" /> Invoices</span><strong>{summary.invoices.total}</strong><small>{summary.offers} offers · {summary.documents} documents</small></article>
          </section>
          {summary.accounts.pending > 0 && <section className="management-panel management-callout">
            <div><strong>{summary.accounts.pending} account{summary.accounts.pending === 1 ? ' is' : 's are'} waiting for you.</strong><span>Nobody can sign in or act until a manager approves them.</span></div>
            <Button onClick={() => setTab('approvals')}>Review approvals <ArrowRight aria-hidden="true" /></Button>
          </section>}
          <div className="management-grid">
            <section className="management-panel">
              <div className="management-panel-heading"><div><p className="eyebrow">Network</p><h2>Organizations & accounts</h2></div><Users aria-hidden="true" /></div>
              <div className="management-breakdown">
                {organizationRoles.map((role) => <div key={role}><span>{roleName(role)} organizations</span><strong>{summary.organizations.byRole.find((group) => group.role === role)?.count ?? 0}</strong></div>)}
                {(['ADMIN', 'MANAGER', ...organizationRoles] as const).map((role) => <div key={role}><span>{roleName(role)} accounts</span><strong>{summary.accounts.byRole.filter((group) => group.role === role).reduce((total, group) => total + group.count, 0)}</strong></div>)}
              </div>
            </section>
            <section className="management-panel">
              <div className="management-panel-heading"><div><p className="eyebrow">Finance workflow</p><h2>Invoice pipeline</h2></div><Activity aria-hidden="true" /></div>
              <div className="management-breakdown">
                {summary.invoices.groups.length ? summary.invoices.groups.map((group) => <div key={`${group.status}-${group.currency}`}><span>{statusName(group.status)} · {group.currency}</span><strong>{group.count}</strong></div>) : <p className="management-empty">No invoices yet.</p>}
              </div>
              <div className="management-totals"><span>Payments recorded</span><strong>{summary.payments.total}</strong></div>
              {summary.payments.groups.map((group) => <div className="management-totals" key={group.kind}><span>{statusName(group.kind)}</span><strong>{group.count}</strong></div>)}
            </section>
          </div>
        </>}

        {tab === 'approvals' && <section className="management-panel management-queue">
          <div className="management-panel-heading">
            <div><p className="eyebrow">Action queue</p><h2>Waiting for approval</h2></div>
            {pending.length > 1 && <Button disabled={busyId === 'all'} onClick={() => void approveAll()}><Check aria-hidden="true" /> Approve all ({pending.length})</Button>}
          </div>
          {pending.length ? <div className="account-table">{pending.map(accountRow)}</div> : <p className="management-empty">Nothing is waiting for approval.</p>}
        </section>}

        {tab === 'accounts' && <section className="management-panel">
          <div className="management-panel-heading">
            <div><p className="eyebrow">Account controls</p><h2>{isAdmin ? 'All accounts' : 'Organization accounts'}</h2></div>
            <label className="management-filter">Show
              <select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value as AccountRole | 'ALL')}>
                <option value="ALL">Everyone</option>
                {(isAdmin ? ['SUPPLIER', 'BUYER', 'LENDER', 'MANAGER', 'ADMIN'] as const : organizationRoles).map((role) => <option key={role} value={role}>{roleName(role)}s</option>)}
              </select>
            </label>
          </div>
          {people.length ? <div className="account-table">{people.map(accountRow)}</div> : <p className="management-empty">No accounts to show.</p>}
        </section>}

        {tab === 'invoices' && <section className="management-panel">
          <div className="management-panel-heading"><div><p className="eyebrow">Private activity totals</p><h2>Invoice participation</h2></div><FileText aria-hidden="true" /></div>
          <p className="management-empty">Participant names, invoice references, amounts and documents are private. These totals count how many invoices each role has participated in.</p>
          <div className="management-breakdown">
            {organizationRoles.map((role) => <div key={role}><span>{roleName(role)} invoice participations</span><strong>{summary.invoices.participationByRole[role]}</strong></div>)}
          </div>
          <h3>Invoices by status</h3>
          <div className="management-breakdown">
            {summary.invoices.groups.length ? summary.invoices.groups.map((group) => <div key={`${group.status}-${group.currency}`}><span>{statusName(group.status)} · {group.currency}</span><strong>{group.count}</strong></div>) : <p className="management-empty">No invoices have been created yet.</p>}
          </div>
        </section>}

        {tab === 'managers' && isAdmin && <>
          <section className="management-panel management-manager-form">
            <div className="management-panel-heading"><div><p className="eyebrow">Super admin tools</p><h2>Create a manager</h2></div><LockKeyhole aria-hidden="true" /></div>
            <form className="auth-inline-form" onSubmit={(event) => void addManager(event)}>
              <label>Name<input required maxLength={120} value={manager.name} onChange={(event) => setManager({ ...manager, name: event.target.value })} /></label>
              <label>Email<input required type="email" value={manager.email} onChange={(event) => setManager({ ...manager, email: event.target.value })} /></label>
              <label>Temporary password<input required minLength={12} type="password" autoComplete="new-password" value={manager.password} onChange={(event) => setManager({ ...manager, password: event.target.value })} /></label>
              <Button type="submit" disabled={busyId === 'manager'}>Create manager</Button>
            </form>
          </section>
          <section className="management-panel">
            <div className="management-panel-heading"><div><p className="eyebrow">Team</p><h2>Managers</h2></div><Users aria-hidden="true" /></div>
            {managers.length ? <div className="account-table">{managers.map(accountRow)}</div> : <p className="management-empty">No managers yet.</p>}
          </section>
        </>}
      </>}
    </div>
  </main>
}
