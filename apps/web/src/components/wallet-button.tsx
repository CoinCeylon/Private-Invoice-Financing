import { ChevronDown, Copy, Unplug, Wallet } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import { copyToClipboard } from '../lib/clipboard'
import type { InstalledWallet } from '../lib/wallet'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'

export type WalletConnection =
  | { status: 'disconnected' }
  | { status: 'connecting' }
  | { status: 'connected'; address: string; label: string; balance: string }

interface WalletButtonProps {
  connection: WalletConnection
  /** `null` while Mesh is loading and the browser is being asked for wallets. */
  wallets: InstalledWallet[] | null
  onOpen: () => void
  onConnect: (wallet: InstalledWallet) => void
  onDisconnect: () => void
}

export function WalletButton({ connection, wallets, onOpen, onConnect, onDisconnect }: WalletButtonProps) {
  const button = useRef<HTMLButtonElement>(null)
  const restoreFocus = useRef(false)

  useLayoutEffect(() => {
    if (restoreFocus.current) {
      button.current?.focus()
      restoreFocus.current = false
    }
  }, [connection.status])

  function changeConnection(change: () => void) {
    restoreFocus.current = true
    change()
  }

  if (connection.status !== 'connected') {
    const connecting = connection.status === 'connecting'
    return (
      <DropdownMenu onOpenChange={(open) => open && onOpen()}>
        <DropdownMenuTrigger asChild>
          <Button variant="primary" className="wallet-button" ref={button} disabled={connecting}>
            <Wallet aria-hidden="true" />
            {connecting ? 'Connecting…' : 'Connect wallet'}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>Choose a preprod wallet</DropdownMenuLabel>
          <DropdownMenuSeparator />
          {wallets === null ? (
            <DropdownMenuItem disabled>Looking for wallets…</DropdownMenuItem>
          ) : wallets.length === 0 ? (
            <div className="wallet-install-options" role="group" aria-label="Install a Cardano wallet">
              <p>No CIP-30 wallet found in this browser.</p>
              <p>Install a wallet extension, then return here and reconnect.</p>
              <div>
                <a href="https://eternl.io/" target="_blank" rel="noopener noreferrer">Get Eternl <span aria-hidden="true">↗</span></a>
                <a href="https://www.lace.io/" target="_blank" rel="noopener noreferrer">Get Lace <span aria-hidden="true">↗</span></a>
              </div>
            </div>
          ) : wallets.map((wallet) => (
            <DropdownMenuItem key={wallet.id} onSelect={() => changeConnection(() => onConnect(wallet))}>
              <Wallet aria-hidden="true" /> {wallet.name}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    )
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button className="wallet-button" ref={button} aria-label="Wallet connected, open wallet menu">
          <Wallet aria-hidden="true" />
          <span>Wallet connected</span>
          <ChevronDown className="menu-chevron" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent>
        <DropdownMenuLabel>{connection.label} · {connection.balance} tADA</DropdownMenuLabel>
        <DropdownMenuLabel className="mono wallet-address">{connection.address.slice(0, 14)}…{connection.address.slice(-6)}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => void copyToClipboard(connection.address, 'Wallet address')}>
          <Copy aria-hidden="true" /> Copy address
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={() => changeConnection(onDisconnect)}>
          <Unplug aria-hidden="true" /> Disconnect
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
