import { useEffect, useState, type ReactNode } from 'react';
import {
  ArrowDownLeft, ArrowUpRight, BookOpen, Bot, CheckCircle2, Coins, Cpu, FileText, Gem, History, Home, Info,
  KeyRound, Lock, Minus, Moon, Plus, Printer, Server, Settings as SettingsIcon, Shield, ShieldCheck, Sun, Unlock, Users, Video, Wallet, X, XCircle,
} from 'lucide-react';
import { useApp, type Route } from './lib/appstate';
import { api } from './lib/api';
import { Button, Dialog, Field, Pill, Tip } from './ui';
import { Dashboard } from './modules/wallet/Dashboard';
import { Send } from './modules/wallet/Send';
import { Receive } from './modules/wallet/Receive';
import { CoinsView } from './modules/wallet/Coins';
import { HistoryView } from './modules/wallet/History';
import { TxEditor } from './modules/wallet/TxEditor';
import { Multisig } from './modules/wallet/Multisig';
import { Wallets } from './modules/wallet/Wallets';
import { Ordinals } from './modules/ordinals/Ordinals';
import { PaperWallet } from './modules/paperwallet/PaperWallet';
import { Studio } from './modules/studio/Studio';
import { Miner } from './modules/miner/Miner';
import { SettingsView } from './modules/settings/Settings';
import { Help } from './modules/help/Help';
import { Meet } from './modules/boostr/Meet';
import { NodeView } from './modules/node/Node';
import { Welcome } from './modules/node/Welcome';
import { BoostrDialog, RoomRequestDialog } from './modules/boostr/MeetParts';

interface NavItem { id: Route; label: string; icon: ReactNode; tip: string; key?: string }

const NAV: { group: string; items: NavItem[] }[] = [
  {
    group: 'Wallet',
    items: [
      { id: 'dashboard', label: 'Overview', icon: <Home aria-hidden="true" />, tip: 'Balance, recent activity and connection status', key: '1' },
      { id: 'send', label: 'Send', icon: <ArrowUpRight aria-hidden="true" />, tip: 'Send BSTY. Choose coins and fees yourself if you like.', key: '2' },
      { id: 'receive', label: 'Receive', icon: <ArrowDownLeft aria-hidden="true" />, tip: 'Get a fresh address and QR code to receive BSTY', key: '3' },
      { id: 'coins', label: 'Coins', icon: <Coins aria-hidden="true" />, tip: 'Every coin (UTXO) in the wallet: label, freeze and pick them', key: '4' },
      { id: 'history', label: 'History', icon: <History aria-hidden="true" />, tip: 'All transactions with your labels', key: '5' },
      { id: 'editor', label: 'Transaction editor', icon: <FileText aria-hidden="true" />, tip: 'Inspect, sign and broadcast PSBTs, including multisig and hardware wallets', key: '6' },
      { id: 'multisig', label: 'Multisig', icon: <Users aria-hidden="true" />, tip: 'Create a wallet that needs several keys to spend' },
      { id: 'wallets', label: 'Wallets', icon: <Wallet aria-hidden="true" />, tip: 'Open, create or back up wallets' },
    ],
  },
  {
    group: 'GlobalBoost',
    items: [
      { id: 'node', label: 'Node', icon: <Server aria-hidden="true" />, tip: 'The built-in GlobalBoost node: status, sync progress and disk space' },
      { id: 'miner', label: 'Miner', icon: <Cpu aria-hidden="true" />, tip: 'Mine BSTY with your CPU, solo or with a pool. The miner is included.' },
      { id: 'ordinals', label: 'Ordinals', icon: <Gem aria-hidden="true" />, tip: 'Your inscriptions, the gallery and the live mempool', key: '7' },
      { id: 'paper', label: 'Paper wallet', icon: <Printer aria-hidden="true" />, tip: 'Make offline paper wallets. Works without any connection.', key: '8' },
      { id: 'studio', label: 'Private AI Studio', icon: <Bot aria-hidden="true" />, tip: 'Chat with AI models running on your own computer', key: '9' },
      { id: 'meet', label: 'Meet on Boostr', icon: <Video aria-hidden="true" />, tip: 'Video call other people. Private rooms open in their own wallet window, with no recording.' },
    ],
  },
];

function TorPill() {
  const { tor, settings } = useApp();
  if (!settings || settings.tor.mode === 'off') {
    return <Pill kind="warn" icon={<Shield aria-hidden="true" />} tip="Tor is off. Remote connections show your IP address. Turn Tor on in Settings > Privacy.">Tor off</Pill>;
  }
  if (tor?.state === 'ready') return <Pill kind="ok" icon={<ShieldCheck aria-hidden="true" />} tip="All outside connections go through Tor">Tor on</Pill>;
  if (tor?.state === 'error') return <Pill kind="bad" icon={<XCircle aria-hidden="true" />} tip={tor.message ?? 'Tor problem'}>Tor error</Pill>;
  return <Pill kind="info" icon={<span className="spinner" aria-hidden="true" />} tip={tor?.message ?? 'Connecting to Tor'}>Tor {Math.round((tor?.progress ?? 0) * 100)}%</Pill>;
}

function NodePill() {
  const { node, navigate, settings } = useApp();
  const builtIn = settings?.node.backend === 'bundled_node';
  if (node?.starting) {
    return (
      <Tip text={`The built-in node is starting: ${node.starting}. The wallet connects as soon as it is ready.`} below>
        <button className="pill info" onClick={() => navigate('node')}><span className="spinner" aria-hidden="true" /> Starting node</button>
      </Tip>
    );
  }
  if (!node?.connected) {
    return (
      <Tip text={node?.error?.message ?? 'Not connected to a GlobalBoost node. Click to set up the connection.'} below>
        <button className="pill bad" onClick={() => navigate(builtIn ? 'node' : 'settings')}><XCircle aria-hidden="true" /> Node offline</button>
      </Tip>
    );
  }
  if (node.syncing) {
    return <Pill kind="info" icon={<span className="spinner" aria-hidden="true" />} tip={`Block ${node.blocks.toLocaleString()} of ${node.headers.toLocaleString()}. You can use the wallet; balances update as it catches up.`}>Syncing {(node.progress * 100).toFixed(1)}%</Pill>;
  }
  return <Pill kind="ok" icon={<CheckCircle2 aria-hidden="true" />} tip={`${node.version}, ${node.peers} peers${node.via_tor ? ', over Tor' : ''}`}>Block {node.blocks.toLocaleString()}</Pill>;
}

function UnlockDialog() {
  const { unlockPrompt, toast, refreshWallet } = useApp();
  const [pw, setPw] = useState('');
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!unlockPrompt) return null;
  const close = () => {
    setPw('');
    setErr(null);
    unlockPrompt.resolve(false);
  };
  const submit = async () => {
    setBusy(true);
    setErr(null);
    try {
      await api.unlockWallet(pw, 300);
      setPw('');
      toast('success', 'Wallet unlocked for 5 minutes.');
      refreshWallet();
      unlockPrompt.resolve(true);
    } catch (e) {
      setErr((e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="Unlock your wallet"
      onClose={close}
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" icon={<Unlock aria-hidden="true" />} busy={busy} onClick={submit}>Unlock for 5 minutes</Button>
        </>
      }
    >
      <p className="muted">Your wallet password is needed to sign. It goes only to your GlobalBoost node and is not stored.</p>
      <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
        <Field label="Wallet password" htmlFor="unlock-pw" error={err}>
          <input id="unlock-pw" className="input" type="password" data-autofocus autoComplete="current-password" value={pw} onChange={(e) => setPw(e.target.value)} />
        </Field>
      </form>
    </Dialog>
  );
}

function Toasts() {
  const { toasts, dismissToast } = useApp();
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'success' ? <CheckCircle2 aria-hidden="true" /> : t.kind === 'error' ? <XCircle aria-hidden="true" /> : <Info aria-hidden="true" />}
          <div>{t.message}</div>
          <Button variant="ghost" size="sm" className="toast-close" icon={<X aria-hidden="true" />} aria-label="Dismiss message" onClick={() => dismissToast(t.id)} />
        </div>
      ))}
    </div>
  );
}

function Page({ route }: { route: Route }) {
  switch (route) {
    case 'dashboard': return <Dashboard />;
    case 'send': return <Send />;
    case 'receive': return <Receive />;
    case 'coins': return <CoinsView />;
    case 'history': return <HistoryView />;
    case 'editor': return <TxEditor />;
    case 'multisig': return <Multisig />;
    case 'wallets': return <Wallets />;
    case 'ordinals': return <Ordinals />;
    case 'paper': return <PaperWallet />;
    case 'studio': return <Studio />;
    case 'miner': return <Miner />;
    case 'meet': return <Meet />;
    case 'node': return <NodeView />;
    case 'settings': return <SettingsView />;
    case 'help': return <Help />;
  }
}

const TITLES: Record<Route, string> = {
  dashboard: 'Overview', send: 'Send', receive: 'Receive', coins: 'Coins', history: 'History', editor: 'Transaction editor',
  multisig: 'Multisig', wallets: 'Wallets', ordinals: 'Ordinals', paper: 'Paper wallet', studio: 'Private AI Studio', miner: 'Miner', meet: 'Meet on Boostr', node: 'Node',
  settings: 'Settings', help: 'Help',
};

export function App() {
  const { route, navigate, settings, setAppearance, wallet, requestUnlock, toast, refreshWallet } = useApp();
  const theme = settings?.appearance.theme ?? 'dark';
  const scale = settings?.appearance.font_scale ?? 1;

  // Keyboard shortcuts: Ctrl/Cmd + 1..9 for the main screens.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const item = NAV.flatMap((g) => g.items).find((i) => i.key === e.key);
      if (item) {
        e.preventDefault();
        navigate(item.id);
      }
      if (e.key === '=' || e.key === '+') { e.preventDefault(); setAppearance({ font_scale: Math.min(2, +(scale + 0.1).toFixed(2)) }); }
      if (e.key === '-') { e.preventDefault(); setAppearance({ font_scale: Math.max(0.9, +(scale - 0.1).toFixed(2)) }); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [navigate, setAppearance, scale]);

  useEffect(() => {
    document.title = `${TITLES[route]} - GlobalBoost Wallet`;
  }, [route]);

  return (
    <div className="app">
      <a className="skip-link" href="#main">Skip to content</a>
      <aside className="sidebar" aria-label="Main navigation">
        <a className="brand" href="#main" onClick={(e) => { e.preventDefault(); navigate('dashboard'); }}>
          <img src="/brand/globalboost-icon.png" alt="" />
          <div>
            <div className="brand-name">Global<span>Boost</span></div>
            <span className="brand-sub">BSTY Wallet</span>
          </div>
        </a>
        <nav className="nav">
          {NAV.map((g) => (
            <div key={g.group} role="group" aria-labelledby={`nav-${g.group}`}>
              <div className="nav-group" id={`nav-${g.group}`}>{g.group}</div>
              {g.items.filter((it) => it.id !== 'meet' || settings?.boostr.enabled !== false).map((it) => (
                <Tip key={it.id} text={it.tip + (it.key ? ` (Ctrl+${it.key})` : '')}>
                  <button className="nav-item" aria-current={route === it.id ? 'page' : undefined} onClick={() => navigate(it.id)}>
                    {it.icon}
                    {it.label}
                    {it.id === 'ordinals' && wallet && wallet.inscription_count > 0 && <span className="nav-badge" aria-label={`${wallet.inscription_count} inscriptions`}>{wallet.inscription_count}</span>}
                  </button>
                </Tip>
              ))}
            </div>
          ))}
        </nav>
        <div className="sidebar-foot">
          <button className="nav-item" aria-current={route === 'settings' ? 'page' : undefined} onClick={() => navigate('settings')}><SettingsIcon aria-hidden="true" />Settings</button>
          <button className="nav-item" aria-current={route === 'help' ? 'page' : undefined} onClick={() => navigate('help')}><BookOpen aria-hidden="true" />Help and guides</button>
        </div>
      </aside>

      <header className="topbar">
        <div className="topbar-title">
          <Wallet aria-hidden="true" />
          <span>{wallet ? wallet.name : 'No wallet open'}</span>
          {wallet?.watch_only && <Pill kind="info" tip="This wallet holds no private keys. Sign with your hardware wallet or cosigners.">Watch-only</Pill>}
        </div>
        <div className="topbar-tools">
          <NodePill />
          <TorPill />
          {wallet?.encrypted && (
            wallet.locked ? (
              <Button size="sm" icon={<Lock aria-hidden="true" />} tip="Locked: signing needs your wallet password. Click to unlock for 5 minutes." onClick={() => requestUnlock()}>Locked</Button>
            ) : (
              <Button size="sm" icon={<Unlock aria-hidden="true" />} tip="Unlocked for signing. Click to lock now." onClick={async () => { await api.lockWallet(); toast('info', 'Wallet locked.'); refreshWallet(); }}>Unlocked</Button>
            )
          )}
          <div className="text-size" role="group" aria-label="Text size">
            <span className="label" aria-hidden="true">Text</span>
            <Button size="sm" variant="ghost" icon={<Minus aria-hidden="true" />} aria-label="Smaller text" tip="Smaller text (Ctrl+minus)" onClick={() => setAppearance({ font_scale: Math.max(0.9, +(scale - 0.1).toFixed(2)) })} />
            <span className="small num" aria-live="polite" style={{ minWidth: '3.2rem', textAlign: 'center' }}>{Math.round(scale * 100)}%</span>
            <Button size="sm" variant="ghost" icon={<Plus aria-hidden="true" />} aria-label="Larger text" tip="Larger text (Ctrl+plus)" onClick={() => setAppearance({ font_scale: Math.min(2, +(scale + 0.1).toFixed(2)) })} />
          </div>
          <Button
            size="sm"
            icon={theme === 'dark' ? <Sun aria-hidden="true" /> : <Moon aria-hidden="true" />}
            onClick={() => setAppearance({ theme: theme === 'dark' ? 'light' : 'dark' })}
            tip={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
            aria-pressed={theme === 'light'}
          >
            {theme === 'dark' ? 'Light mode' : 'Dark mode'}
          </Button>
          {!wallet && <Button size="sm" variant="primary" icon={<KeyRound aria-hidden="true" />} onClick={() => navigate('wallets')}>Open a wallet</Button>}
        </div>
      </header>

      <main className="main" id="main" tabIndex={-1}>
        <Page route={route} />
      </main>
      <UnlockDialog />
      <BoostrDialog />
      <RoomRequestDialog />
      <Welcome />
      <Toasts />
    </div>
  );
}
