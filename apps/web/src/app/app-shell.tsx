import { useQueryClient } from '@tanstack/react-query'
import { Link, Outlet, useLocation, useNavigate, useParams, useSearch } from '@tanstack/react-router'
import {
  FileText,
  FilePlus2,
  CircleAlert,
  Landmark,
  Layers,
  LayoutGrid,
  Moon,
  Sun,
} from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Toaster, toast } from 'sonner'
import { Button } from '../components/ui/button'
import { WalletButton } from '../components/wallet-button'
import type { WalletConnection } from '../components/wallet-button'
import { connectWallet, formatAda, installedWallets } from '../lib/wallet'
import type { InstalledWallet } from '../lib/wallet'
import { participants } from '../lib/roles'
import type { Role } from '../lib/roles'
import { AccountStatusPage, AuthPage, accountRoleLabel, workspaceRole } from './auth-page'
import { ManagementDashboard } from './management-dashboard'
import { authApi } from '../lib/auth-api'
import type { Account } from '../lib/auth-api'
import { midnightReadiness, type NetworkStatus } from './network-readiness'

interface AppShellProps {
  role: Role
  account: Account
  onSignedOut: () => void
}

type Theme = 'light' | 'dark'

function useNetworkStatus() {
  const [status, setStatus] = useState({ cardano: 'checking' as NetworkStatus, midnight: 'checking' as NetworkStatus, gemini: 'checking' as NetworkStatus })
  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const response = await fetch('/api/health/networks')
        if (!response.ok) throw new Error('health unavailable')
        const value = await response.json()
        if (active) setStatus({ cardano: value.cardano, midnight: midnightReadiness(value), gemini: value.gemini })
      } catch {
        if (active) setStatus({ cardano: 'down', midnight: 'down', gemini: 'down' })
      }
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 5_000)
    return () => { active = false; window.clearInterval(timer) }
  }, [])
  return status
}

function NetworkRow({ label, status, ai = false }: { label: string; status: NetworkStatus; ai?: boolean }) {
  const wording = status === 'up' ? (label === 'Midnight' ? 'Ready' : 'Live') : status === 'down' ? 'Unavailable' : status === 'setup' ? 'Setup required' :
    status === 'simulated' ? 'Simulated' : status === 'unknown' ? 'Not verified' : status === 'syncing' ? 'Syncing' :
      status === 'funding' ? 'Funding needed' : status === 'binding' ? 'Checking contract' : 'Checking'
  return <span title={`${label}: ${wording}`} aria-label={`${label}: ${wording}`}><span className={`network-node${ai ? ' network-node--ai' : ''} network-node--${status}`} aria-hidden="true" />{label}<small className="network-state">{wording}</small></span>
}

function getInitialTheme(): Theme {
  try {
    const preference = localStorage.getItem('invoice-veil-theme')
    if (preference === 'light' || preference === 'dark') return preference
  } catch {
    // The system preference still applies when storage is unavailable.
  }

  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function AppShell({ role, account, onSignedOut }: AppShellProps) {
  const networks = useNetworkStatus()
  const [wallet, setWallet] = useState<WalletConnection>({ status: 'disconnected' })
  const [wallets, setWallets] = useState<InstalledWallet[] | null>(null)
  const walletPreferenceKey = `invoice-veil-cardano-wallet:${account.id}`

  useEffect(() => {
    let active = true
    let walletId: string | null = null
    try {
      walletId = localStorage.getItem(walletPreferenceKey)
    } catch {
      // Wallet reconnection remains available manually when storage is disabled.
    }
    if (!walletId) return () => { active = false }

    void (async () => {
      const choice = (await installedWallets()).find(({ id }) => id === walletId)
      if (!active || !choice) return
      setWallet({ status: 'connecting' })
      try {
        const connected = await connectWallet(choice)
        if (account.cardanoAddress && connected.address !== account.cardanoAddress) {
          throw new Error('The saved wallet does not match the Cardano wallet linked to this account.')
        }
        await authApi.bindCardanoWallet(connected.address)
        if (active) setWallet({ status: 'connected', address: connected.address, label: connected.name, balance: formatAda(connected.lovelace) })
      } catch {
        if (active) setWallet({ status: 'disconnected' })
      }
    })()

    return () => { active = false }
  }, [account.cardanoAddress, account.id, walletPreferenceKey])

  async function connect(choice: InstalledWallet) {
    setWallet({ status: 'connecting' })
    try {
      const { address, name, lovelace } = await connectWallet(choice)
      await authApi.bindCardanoWallet(address)
      try {
        localStorage.setItem(walletPreferenceKey, choice.id)
      } catch {
        // The wallet stays connected for this session when storage is disabled.
      }
      setWallet({ status: 'connected', address, label: name, balance: formatAda(lovelace) })
    } catch (error) {
      setWallet({ status: 'disconnected' })
      toast.error(error instanceof Error ? error.message : 'The wallet could not be connected.')
    }
  }
  const [theme, setTheme] = useState<Theme>(getInitialTheme)
  const participant = participants[role]
  const organizationName = account.organization?.name ?? account.name
  const pathname = useLocation({ select: (location) => location.pathname })
  const lastPath = useRef(pathname)
  const main = useRef<HTMLElement>(null)

  useLayoutEffect(() => {
    if (lastPath.current === pathname) return
    lastPath.current = pathname
    main.current?.focus({ preventScroll: true })
  }, [pathname])

  const navItems = [
    { to: '/', label: 'Overview', icon: LayoutGrid },
    { to: '/invoices', label: participant.invoiceNav, icon: FileText },
    ...(role === 'supplier' ? [{ to: '/upload', label: 'Upload invoice', icon: FilePlus2 } as const] : []),
    { to: '/settlement', label: role === 'buyer' ? 'Payments' : role === 'supplier' ? 'Settlement' : 'Financing & settlement', icon: Landmark },
    { to: '/defaulted', label: 'Defaulted', icon: CircleAlert },
  ] as const

  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
  }, [theme])

  function toggleTheme() {
    const nextTheme = theme === 'light' ? 'dark' : 'light'
    setTheme(nextTheme)
    try {
      localStorage.setItem('invoice-veil-theme', nextTheme)
    } catch {
      // The theme can still be changed for the current session.
    }
  }

  return (
    <div className="app-frame">
      <a className="skip-link" href="#main-content">Skip to content</a>
      <header className="topbar">
        <Link to="/" search={{ role }} className="brand">
          <span className="brand-mark" aria-hidden="true"><Layers /></span>
          <span>invoice<span className="brand-hyphen">-</span>veil</span>
        </Link>
        <div className="topbar-controls">
          <div className="account-badge"><span className="role-organization">{organizationName}</span><span className="role-title">{accountRoleLabel(account.role)}</span></div>
          <Button variant="ghost" onClick={() => { void authApi.logout().finally(onSignedOut) }}>Sign out</Button>
          <span className="topbar-divider" aria-hidden="true" />
          <span className="network-badge"><span className="status-dot" aria-hidden="true" /> Testnet</span>
          <WalletButton
            connection={wallet}
            wallets={wallets}
            onOpen={() => {
              setWallets(null)
              installedWallets().then(setWallets).catch((error: unknown) => {
                setWallets([])
                toast.error(`The wallet library could not load: ${error instanceof Error ? error.message : 'unknown error'}`)
              })
            }}
            onConnect={(choice) => void connect(choice)}
            onDisconnect={() => {
              try {
                localStorage.removeItem(walletPreferenceKey)
              } catch {
                // The current page still disconnects when storage is disabled.
              }
              setWallet({ status: 'disconnected' })
            }}
          />
        </div>
      </header>

      <aside className="sidebar">
        <nav aria-label={`${participant.role} workspace`}>
          <p className="eyebrow sidebar-caption">Workspace</p>
          {navItems.map((item) => (
            <Link
              className="sidebar-link"
              to={item.to}
              search={{ role }}
              activeOptions={{ exact: true, includeSearch: false }}
              key={item.to}
            >
              <item.icon aria-hidden="true" />
              <span>{item.label}</span>
            </Link>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-networks">
            <p className="eyebrow">Networks</p>
            <NetworkRow label="Cardano preprod" status={networks.cardano} />
            <NetworkRow label="Midnight" status={networks.midnight} />
            <NetworkRow label="Gemini extraction" status={networks.gemini} ai />
          </div>
          <Button variant="ghost" className="theme-button" onClick={toggleTheme} aria-pressed={theme === 'dark'}>
            {theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            Night ledger
          </Button>
        </div>
      </aside>

      <main ref={main} id="main-content" className="workspace" tabIndex={-1}>
        <Outlet />
      </main>
      <Toaster theme={theme} position="bottom-right" />
    </div>
  )
}

export function WorkspaceRoute() {
  const { role = 'supplier' } = useSearch({ from: '__root__' })
  const [account, setAccount] = useState<Account | null>(null)
  const [checked, setChecked] = useState(false)
  const [authError, setAuthError] = useState('')
  // Bumped on every sign-out so the sign-in page starts from an empty form.
  const [session, setSession] = useState(0)
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const pathname = useLocation({ select: (location) => location.pathname })
  const { invoiceId } = useParams({ strict: false })

  useEffect(() => {
    let active = true
    authApi.me().then(({ account: current }) => {
      if (active) setAccount(current)
    }).catch((error: unknown) => {
      if (active && error instanceof Error && !error.message.includes('Sign in')) setAuthError(error.message)
    }).finally(() => { if (active) setChecked(true) })
    return () => { active = false }
  }, [])

  // Cached invoices belong to the previous user, so they are dropped when the signed-in account changes.
  function signedIn(next: Account) {
    queryClient.clear()
    setAuthError('')
    setAccount(next)
  }

  function signedOut() {
    queryClient.clear()
    setAccount(null)
    setAuthError('')
    setSession((current) => current + 1)
    void navigate({ to: '/', search: {}, replace: true })
  }

  if (!checked) return <main className="auth-page"><p>Checking your account…</p></main>
  if (!account) return <AuthPage key={session} initialError={authError} onSignedIn={signedIn} />
  if (account.status !== 'ACTIVE') return <AccountStatusPage account={account} onSignedOut={signedOut} />
  if (account.role === 'ADMIN' || account.role === 'MANAGER') return <ManagementDashboard account={account} onSignedOut={signedOut} />
  const workspace = workspaceRole(account)
  if (!workspace) return <AccountStatusPage account={account} onSignedOut={signedOut} />
  const currentRole = role === workspace ? role : workspace
  if (currentRole !== role) {
    const search = { role: workspace }
    if (invoiceId) void navigate({ to: '/invoice/$invoiceId', params: { invoiceId }, search, resetScroll: false })
    else {
      const to = pathname === '/upload' || pathname === '/invoices' ? '/invoices'
        : pathname === '/settlement' || pathname === '/defaulted' ? pathname : '/'
      void navigate({ to, search })
    }
  }
  return <AppShell role={workspace} account={account} onSignedOut={signedOut} />
}
