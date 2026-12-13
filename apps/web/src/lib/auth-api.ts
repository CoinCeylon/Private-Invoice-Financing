export type AccountRole = 'SUPPLIER' | 'BUYER' | 'LENDER' | 'MANAGER' | 'ADMIN'
export type AccountStatus = 'PENDING' | 'ACTIVE' | 'SUSPENDED'

export interface Account {
  id: string
  email: string
  name: string
  role: AccountRole
  status: AccountStatus
  cardanoAddress?: string | null
  organization: { id: string; name: string } | null
}

export interface ManagementSummary {
  accounts: {
    total: number; active: number; pending: number; suspended: number
    byRole: Array<{ role: AccountRole; status: AccountStatus; count: number }>
  }
  organizations: { total: number; byRole: Array<{ role: 'SUPPLIER' | 'BUYER' | 'LENDER'; count: number }> }
  invoices: { total: number; groups: Array<{ status: string; currency: string; count: number; amountMinor: string }> }
  payments: { total: number; groups: Array<{ kind: string; currency: string; count: number; amountMinor: string }> }
  offers: number
  documents: number
  recentInvoices: Array<{
    id: string; reference: string; status: string; currency: string; amountMinor: string
    createdAt: string; supplier: string; buyer: string
  }>
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', ...init.headers },
    })
  } catch (error) {
    throw new Error('The account service could not be reached. Check that the API is running.', { cause: error })
  }
  if (!response.ok) {
    const body = await response.json().catch(() => null) as { error?: string } | null
    throw new Error(body?.error ?? `The server answered ${response.status}.`)
  }
  return (response.status === 204 ? undefined : response.json()) as Promise<T>
}

export const authApi = {
  me: () => request<{ account: Account }>('/auth/me'),
  bindCardanoWallet: (address: string) => request<{ account: Account }>('/auth/cardano-wallet', {
    method: 'POST', body: JSON.stringify({ address }),
  }),
  buyers: () => request<{ buyers: Array<{ id: string; name: string }> }>('/organizations/buyers'),
  login: (email: string, password: string) => request<{ account: Account }>('/auth/login', {
    method: 'POST', body: JSON.stringify({ email, password }),
  }),
  register: (details: {
    name: string; email: string; password: string; organization: string; role: 'SUPPLIER' | 'BUYER' | 'LENDER'
    bankName?: string; bankBranch?: string; bankAccount?: string
  }) =>
    request<{ account: Account; pendingApproval: boolean }>('/auth/register', {
      method: 'POST', body: JSON.stringify(details),
    }),
  bootstrapAdmin: (details: { name: string; email: string; password: string; token: string }) =>
    request<{ account: Account }>('/auth/bootstrap-admin', {
      method: 'POST', headers: { 'x-admin-bootstrap-token': details.token },
      body: JSON.stringify({ name: details.name, email: details.email, password: details.password }),
    }),
  logout: () => request<void>('/auth/logout', { method: 'POST' }),
  accounts: () => request<{ accounts: Account[] }>('/management/accounts'),
  summary: () => request<ManagementSummary>('/management/summary'),
  setStatus: (id: string, status: 'ACTIVE' | 'SUSPENDED') => request<{ account: Account }>(`/management/accounts/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: JSON.stringify({ status }),
  }),
  approvePending: () => request<{ approved: number }>('/management/accounts/approve-pending', { method: 'POST' }),
  createManager: (details: { name: string; email: string; password: string }) => request<{ account: Account }>('/management/managers', {
    method: 'POST', body: JSON.stringify(details),
  }),
}
