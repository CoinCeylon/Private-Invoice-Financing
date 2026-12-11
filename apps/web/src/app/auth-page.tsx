import { ArrowRight, Building2, FileText, Layers, LockKeyhole, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Button } from '../components/ui/button'
import { authApi } from '../lib/auth-api'
import type { Account, AccountRole } from '../lib/auth-api'

interface AuthPageProps {
  initialAccount?: Account
  onSignedIn: (account: Account) => void
  onSignedOut: () => void
}

type Mode = 'login' | 'register' | 'bootstrap'

export function AuthPage({ initialAccount, onSignedIn, onSignedOut }: AuthPageProps) {
  const [account, setAccount] = useState<Account | null>(initialAccount ?? null)
  const [mode, setMode] = useState<Mode>('login')
  const [signupStep, setSignupStep] = useState(0)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)
  const [accounts, setAccounts] = useState<Account[]>([])
  const [form, setForm] = useState({
    name: '', email: '', password: '', organization: '', role: 'SUPPLIER' as 'SUPPLIER' | 'BUYER' | 'LENDER',
    bankName: '', bankBranch: '', bankAccount: '', token: '',
  })
  const [manager, setManager] = useState({ name: '', email: '', password: '' })

  useEffect(() => {
    if (!account || (account.role !== 'ADMIN' && account.role !== 'MANAGER')) return
    authApi.accounts().then((result) => setAccounts(result.accounts)).catch((reason: unknown) => {
      setError(reason instanceof Error ? reason.message : 'Could not load accounts.')
    })
  }, [account])

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    setNotice('')
    if (mode === 'register' && signupStep < (form.role === 'LENDER' ? 2 : 1)) {
      setSignupStep((current) => current + 1)
      return
    }
    setBusy(true)
    try {
      if (mode === 'login') {
        const result = await authApi.login(form.email, form.password)
        setAccount(result.account)
        onSignedIn(result.account)
      } else if (mode === 'register') {
        const result = await authApi.register(form)
        if (result.pendingApproval) {
          setNotice('Your supplier account is waiting for a manager to approve it. You can sign in after approval.')
          setSignupStep(0)
          setMode('login')
        } else {
          setAccount(result.account)
          onSignedIn(result.account)
        }
      } else {
        const result = await authApi.bootstrapAdmin({ ...form, token: form.token })
        setAccount(result.account)
        onSignedIn(result.account)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not complete the request.')
    } finally {
      setBusy(false)
    }
  }

  async function signOut() {
    await authApi.logout().catch(() => undefined)
    setAccount(null)
    setAccounts([])
    onSignedOut()
  }

  async function changeStatus(target: Account, status: 'ACTIVE' | 'SUSPENDED') {
    setError('')
    try {
      const result = await authApi.setStatus(target.id, status)
      setAccounts((current) => current.map((item) => item.id === result.account.id ? result.account : item))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not update the account.')
    }
  }

  async function addManager(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setError('')
    try {
      const result = await authApi.createManager(manager)
      setAccounts((current) => [result.account, ...current])
      setManager({ name: '', email: '', password: '' })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Could not create manager.')
    }
  }

  if (account && (account.role === 'ADMIN' || account.role === 'MANAGER')) {
    return <main className="auth-page"><section className="auth-card auth-card--wide">
      <header className="auth-heading"><p className="eyebrow">Account administration</p><h1>{account.role === 'ADMIN' ? 'Admin console' : 'Manager console'}</h1>
        <p>Signed in as {account.name} · {account.email}</p></header>
      {error && <p className="auth-error" role="alert">{error}</p>}
      {account.role === 'ADMIN' && <form className="auth-inline-form" onSubmit={(event) => void addManager(event)}>
        <h2>Create manager account</h2>
        <label>Name<input required maxLength={120} value={manager.name} onChange={(event) => setManager({ ...manager, name: event.target.value })} /></label>
        <label>Email<input required type="email" value={manager.email} onChange={(event) => setManager({ ...manager, email: event.target.value })} /></label>
        <label>Temporary password<input required minLength={12} type="password" value={manager.password} onChange={(event) => setManager({ ...manager, password: event.target.value })} /></label>
        <Button type="submit">Create manager</Button>
      </form>}
      <h2>Accounts</h2>
      <div className="account-table">{accounts.map((item) => <article className="account-row" key={item.id}>
        <div><strong>{item.organization?.name ?? item.name}</strong><span>{item.email} · {item.role} · {item.status}</span></div>
        <div className="account-actions">{item.role === 'SUPPLIER' && item.status === 'PENDING' && <Button onClick={() => void changeStatus(item, 'ACTIVE')}>Approve supplier</Button>}
          {(item.role === 'SUPPLIER' || item.role === 'BUYER' || item.role === 'LENDER' || (account.role === 'ADMIN' && item.role === 'MANAGER')) &&
            <Button variant="outline" onClick={() => void changeStatus(item, item.status === 'SUSPENDED' ? 'ACTIVE' : 'SUSPENDED')}>{item.status === 'SUSPENDED' ? 'Restore' : 'Restrict'}</Button>}
        </div>
      </article>)}</div>
      <Button variant="ghost" onClick={() => void signOut()}>Sign out</Button>
    </section></main>
  }

  if (account) return <main className="auth-page"><section className="auth-card">
    <p className="eyebrow">Account status</p><h1>Account restricted</h1><p>{account.status === 'PENDING' ? 'Your supplier registration is waiting for manager approval. Invoice upload will be available after approval.' : 'Your account is suspended. Contact a manager for help.'}</p>
    <Button onClick={() => void signOut()}>Sign out</Button>
  </section></main>

  const isRegister = mode === 'register'
  const signupSteps = form.role === 'LENDER' ? 3 : 2
  return <main className="auth-page auth-page--entry">
    <div className="auth-entry">
      <section className="auth-story auth-story--motion" aria-label="Invoice Veil private finance workspace">
        <div className="auth-brand"><span className="auth-brand-mark"><Layers aria-hidden="true" /></span><span>invoice<span>veil</span></span></div>
        <div className="auth-story-copy">
          <p className="auth-kicker"><span /> PRIVATE FINANCE WORKSPACE</p>
          <h2>Move business forward.<br /><em>Keep trust in focus.</em></h2>
          <p>Bring suppliers, buyers, and lenders together to move invoices with clarity and control.</p>
        </div>
        <div className="auth-visual" aria-hidden="true">
          <div className="auth-visual-top"><span><LockKeyhole /> Protected workspace</span><span className="auth-visual-spark">✳</span></div>
          <div className="auth-journey">
            <div className="auth-journey-track"><span className="auth-journey-light" /></div>
            <div className="auth-journey-steps">
              <div className="auth-journey-step"><span className="auth-journey-icon"><FileText /></span><strong>Supplier</strong><small>Submit invoice</small></div>
              <div className="auth-journey-step"><span className="auth-journey-icon"><ShieldCheck /></span><strong>Buyer</strong><small>Approve securely</small></div>
              <div className="auth-journey-step"><span className="auth-journey-icon"><LockKeyhole /></span><strong>Lender</strong><small>Fund with clarity</small></div>
            </div>
          </div>
        </div>
      </section>
      <section className="auth-panel">
        <div className="auth-panel-mobile-brand"><span className="auth-brand-mark"><Layers aria-hidden="true" /></span><span>invoice<span>veil</span></span></div>
        <header className="auth-heading">
          <p className="auth-panel-kicker">{mode === 'bootstrap' ? 'SOFTWARE OWNER' : isRegister ? 'JOIN YOUR NETWORK' : 'SECURE SIGN IN'}</p>
          <h1>{mode === 'bootstrap' ? 'Set up your admin' : isRegister ? 'Create your account' : 'Welcome back'}</h1>
          <p>{mode === 'bootstrap' ? 'Create the owner account for this Invoice Veil workspace.' : isRegister ? 'Start with your organization and choose how you work.' : 'Sign in to your organization workspace.'}</p>
        </header>
        {notice && <p className="auth-notice" role="status">{notice}</p>}
        {error && <p className="auth-error" role="alert">{error}</p>}
        {isRegister && <p className="auth-step-label">Step {signupStep + 1} of {signupSteps} · {signupStep === 0 ? 'Your details' : signupStep === 1 ? 'Organization' : 'Payout details'}</p>}
        <form className="auth-form" onSubmit={(event) => void submit(event)}>
          {((isRegister && signupStep === 0) || mode === 'bootstrap') && <label>Your name<input autoComplete="name" required maxLength={120} value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>}
          {(!isRegister || signupStep === 0) && <label>Email address<input autoComplete="email" type="email" required value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></label>}
          {isRegister && signupStep === 1 && <>
            <label>Organization name<input autoComplete="organization" required maxLength={160} value={form.organization} onChange={(event) => setForm({ ...form, organization: event.target.value })} /></label>
            <label>Account type<select value={form.role} onChange={(event) => setForm({ ...form, role: event.target.value as typeof form.role })}>
              <option value="SUPPLIER">Supplier</option><option value="BUYER">Buyer</option><option value="LENDER">Lender</option>
            </select></label>
          </>}
          {isRegister && signupStep === 2 && <>
            <label>Bank name<input required maxLength={120} autoComplete="organization" value={form.bankName} onChange={(event) => setForm({ ...form, bankName: event.target.value })} /></label>
            <label>Bank branch<input required maxLength={120} value={form.bankBranch} onChange={(event) => setForm({ ...form, bankBranch: event.target.value })} /></label>
            <label>Account number<input required maxLength={64} autoComplete="off" value={form.bankAccount} onChange={(event) => setForm({ ...form, bankAccount: event.target.value })} /></label>
          </>}
          {mode === 'bootstrap' && <label>One-time admin setup token<input required type="password" value={form.token} onChange={(event) => setForm({ ...form, token: event.target.value })} /></label>}
          {(!isRegister || signupStep === 0) && <label>Password<input autoComplete={isRegister || mode === 'bootstrap' ? 'new-password' : 'current-password'} minLength={isRegister || mode === 'bootstrap' ? 12 : 1} type="password" required value={form.password} onChange={(event) => setForm({ ...form, password: event.target.value })} />
            {(isRegister || mode === 'bootstrap') && <small>Use at least 12 characters.</small>}</label>}
          <div className="auth-form-actions">
            {isRegister && signupStep > 0 && <Button variant="outline" type="button" onClick={() => setSignupStep((current) => current - 1)}>Back</Button>}
            <Button className="auth-submit" variant="primary" type="submit" disabled={busy}>{busy ? 'Please wait…' : mode === 'bootstrap' ? 'Create admin account' : isRegister ? signupStep < signupSteps - 1 ? 'Continue' : 'Create organization account' : 'Sign in'}<ArrowRight aria-hidden="true" /></Button>
          </div>
        </form>
        <div className="auth-entry-actions">
          {mode === 'login' ? <>
            <div className="auth-create-row"><div><strong>New to Invoice Veil?</strong><span>Create a secure workspace for your organization.</span></div>
              <Button variant="outline" onClick={() => { setSignupStep(0); setMode('register') }}><Building2 aria-hidden="true" /> Create account</Button></div>
            <button className="auth-admin-link" onClick={() => setMode('bootstrap')}><ShieldCheck aria-hidden="true" /> First-time admin setup <ArrowRight aria-hidden="true" /></button>
          </> : <button className="auth-back-link" onClick={() => { setSignupStep(0); setMode('login') }}><ArrowRight aria-hidden="true" /> Back to sign in</button>}
        </div>
        <p className="auth-privacy-note"><LockKeyhole aria-hidden="true" /> Your organization data stays behind your sign-in.</p>
      </section>
    </div>
  </main>
}

export function workspaceRole(account: Account): 'supplier' | 'buyer' | 'lender-a' | 'lender-b' | null {
  if (account.role === 'SUPPLIER') return 'supplier'
  if (account.role === 'BUYER') return 'buyer'
  if (account.role === 'LENDER') return 'lender-a'
  return null
}

export function accountRoleLabel(role: AccountRole): string {
  return role[0] + role.slice(1).toLowerCase()
}
