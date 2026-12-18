import { ArrowDownLeft, ArrowUpRight, CheckCircle2, Circle, Coins, Cpu, Gem, History, Pickaxe, Server, ShieldCheck, Video } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatAmount, timeAgo } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import { Amount, Button, Callout, Empty, PageHead, Progress } from '../../ui';

function Check({ ok, children, action }: { ok: boolean; children: string; action?: React.ReactNode }) {
  return (
    <li className="row" style={{ gap: '0.75rem', minHeight: '2.6rem' }}>
      {ok ? <CheckCircle2 color="var(--success)" aria-hidden="true" /> : <Circle color="var(--warning)" aria-hidden="true" />}
      <span>{children}<span className="sr-only">{ok ? ' (done)' : ' (not done)'}</span></span>
      <span className="spacer" />
      {!ok && action}
    </li>
  );
}

export function Dashboard() {
  const { wallet, node, unit, navigate, settings, tor, dataVersion } = useApp();
  const txs = useLoad(() => (wallet ? api.listTransactions(6) : Promise.resolve([])), [wallet?.name, dataVersion]);

  if (!wallet) {
    return (
      <>
        <PageHead title="Overview" intro="Welcome to GlobalBoost Wallet." helpTopic="getting-started" onHelp={(t) => navigate('help', { helpTopic: t })} />
        {node?.starting ? (
          <Callout kind="info" title="The built-in node is starting">
            <p>{node.starting}. The wallet connects as soon as it is ready.</p>
            <Button icon={<Server aria-hidden="true" />} onClick={() => navigate('node')}>Open Node</Button>
          </Callout>
        ) : !node?.connected && (
          <Callout kind="caution" title="Not connected to a GlobalBoost node">
            <p>{node?.error?.message ?? 'The wallet needs a GlobalBoost Core node to see your balance and send coins.'}</p>
            {settings?.node.backend === 'bundled_node'
              ? <Button variant="primary" icon={<Server aria-hidden="true" />} onClick={() => navigate('node')}>Open Node</Button>
              : <Button variant="primary" onClick={() => navigate('settings')}>Set up the connection</Button>}
          </Callout>
        )}
        <div style={{ height: '1.5rem' }} />
        <Empty icon={<Coins size={32} />} title="Open or create a wallet">
          <p>Your keys stay in your own GlobalBoost node, encrypted with your password.</p>
          <Button variant="primary" onClick={() => navigate('wallets')}>Go to wallets</Button>
        </Empty>
        <section className="card row" style={{ marginTop: '1.5rem', gap: '1rem', flexWrap: 'wrap' }} aria-labelledby="nm-card-h">
          <Server aria-hidden="true" />
          <div style={{ flex: 1, minWidth: '16rem' }}>
            <h2 id="nm-card-h" style={{ margin: 0 }}>Node and miner</h2>
            <p className="muted" style={{ margin: '0.25rem 0 0' }}>Both are included with the wallet. See the node's progress, or mine BSTY with your processor.</p>
          </div>
          <div className="btn-row">
            <Button icon={<Server aria-hidden="true" />} onClick={() => navigate('node')}>Node</Button>
            <Button icon={<Cpu aria-hidden="true" />} onClick={() => navigate('miner')}>Miner</Button>
          </div>
        </section>
        {settings?.boostr.enabled && (
          <section className="card row" style={{ marginTop: '1.5rem', gap: '1rem', flexWrap: 'wrap' }} aria-labelledby="meet-card-h">
            <Video aria-hidden="true" />
            <div style={{ flex: 1, minWidth: '16rem' }}>
              <h2 id="meet-card-h" style={{ margin: 0 }}>Meet on Boostr</h2>
              <p className="muted" style={{ margin: '0.25rem 0 0' }}>Video rooms work without a wallet: start a private room or join one by name.</p>
            </div>
            <Button onClick={() => navigate('meet')}>Open Meet on Boostr</Button>
          </section>
        )}
      </>
    );
  }

  const total = wallet.spendable + wallet.pending + wallet.immature;
  return (
    <>
      <PageHead title="Overview" helpTopic="getting-started" onHelp={(t) => navigate('help', { helpTopic: t })} />
      <div className="grid grid-2">
        <section className="card balance-card" aria-labelledby="bal-h">
          <div className="balance-label" id="bal-h">Spendable balance</div>
          <div className="balance-main">
            {formatAmount(wallet.spendable, unit, { withUnit: false })}
            <span className="unit">{unit}</span>
          </div>
          <div className="row" style={{ gap: '2rem', marginBottom: '1.25rem' }}>
            <div className="stat">
              <span className="stat-label">Waiting to confirm</span>
              <Amount boosts={wallet.pending} unit={unit} className="stat-value" />
            </div>
            <div className="stat">
              <span className="stat-label">Mining rewards maturing</span>
              <Amount boosts={wallet.immature} unit={unit} className="stat-value" />
            </div>
            <div className="stat">
              <span className="stat-label">Total</span>
              <Amount boosts={total} unit={unit} className="stat-value" />
            </div>
          </div>
          <div className="btn-row">
            <Button variant="primary" size="lg" icon={<ArrowUpRight aria-hidden="true" />} onClick={() => navigate("send")}>Send</Button>
            <Button size="lg" icon={<ArrowDownLeft aria-hidden="true" />} onClick={() => navigate('receive')}>Receive</Button>
            {settings?.boostr.enabled && (
              <Button size="lg" icon={<Video aria-hidden="true" />} tip="Video call other GlobalBoost users. Private rooms open in their own wallet window, with no recording." onClick={() => navigate('meet')}>Meet on Boostr</Button>
            )}
          </div>
          {wallet.frozen_value > 0 && (
            <p className="muted small" style={{ marginTop: '1rem', marginBottom: 0 }}>
              {formatAmount(wallet.frozen_value, 'boosts')} ({formatAmount(wallet.frozen_value, 'BSTY')}) in {wallet.frozen_count} coin{wallet.frozen_count === 1 ? '' : 's'} {wallet.frozen_count === 1 ? 'is' : 'are'} not counted as spendable, because {wallet.frozen_count === 1 ? 'it is' : 'they are'} frozen or {wallet.frozen_count === 1 ? 'holds an inscription' : 'hold inscriptions'}.
            </p>
          )}
        </section>

        <section className="card" aria-labelledby="node-h">
          <div className="card-head">
            <h2 id="node-h">{settings?.node.backend === 'bundled_node' ? 'Built-in node' : 'Connection'}</h2>
            <div className="btn-row">
              <Button size="sm" icon={<Server aria-hidden="true" />} onClick={() => navigate('node')} tip="Node status, sync progress and disk space">Node</Button>
              <Button size="sm" icon={<Cpu aria-hidden="true" />} onClick={() => navigate('miner')} tip="Mine BSTY with this computer. The miner is included.">Miner</Button>
            </div>
          </div>
          {node?.connected ? (
            <div className="stack">
              <div>
                <div className="row"><strong>{node.syncing ? 'Catching up with the network' : 'Up to date'}</strong><span className="spacer" /><span className="num">{(node.progress * 100).toFixed(2)}%</span></div>
                <Progress value={node.progress} label="Blockchain sync progress" />
              </div>
              <dl className="kv">
                <dt>Block height</dt><dd className="num">{node.blocks.toLocaleString()}</dd>
                <dt>Peers</dt><dd>{node.peers}{node.onion_peers ? ' (onion peers available)' : ''}</dd>
                <dt>Node</dt><dd>{node.version || 'GlobalBoost Core'}{node.pruned ? ', pruned' : ''}</dd>
                <dt>Privacy</dt><dd>{settings?.tor.mode === 'off' ? 'Tor is off' : tor?.state === 'ready' ? 'Tor is on' : 'Tor is starting'}</dd>
              </dl>
            </div>
          ) : node?.starting ? (
            <Callout kind="info" title="The built-in node is starting">
              <p>{node.starting}. The wallet connects as soon as it is ready.</p>
            </Callout>
          ) : (
            <Callout kind="caution" title="Node offline">
              <p>{node?.error?.message ?? 'Not connected.'}</p>
              <Button onClick={() => navigate(settings?.node.backend === 'bundled_node' ? 'node' : 'settings')}>{settings?.node.backend === 'bundled_node' ? 'Open Node' : 'Check connection settings'}</Button>
            </Callout>
          )}
        </section>
      </div>

      <div className="grid grid-2" style={{ marginTop: '1.5rem' }}>
        <section className="card" aria-labelledby="recent-h">
          <div className="card-head">
            <h2 id="recent-h">Recent activity</h2>
            <Button size="sm" icon={<History aria-hidden="true" />} onClick={() => navigate('history')}>All history</Button>
          </div>
          {txs.loading && !txs.data ? <div className="skeleton" style={{ height: '8rem' }} /> : null}
          {txs.data && txs.data.length === 0 && <p className="muted">No transactions yet. Use Receive to get your first address.</p>}
          {txs.data && txs.data.length > 0 && (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {txs.data.map((t) => (
                <li key={t.txid} className="row" style={{ padding: '0.7rem 0', borderBottom: '1px solid var(--border)', gap: '1rem' }}>
                  {t.category === 'generate' || t.category === 'immature' ? <Pickaxe aria-hidden="true" /> : t.amount >= 0 ? <ArrowDownLeft color="var(--success)" aria-hidden="true" /> : <ArrowUpRight aria-hidden="true" />}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.label || (t.amount >= 0 ? 'Received' : 'Sent')}</div>
                    <div className="small muted">{timeAgo(t.time)}{t.confirmations === 0 ? ' · waiting to confirm' : ''}</div>
                  </div>
                  <Amount boosts={t.amount} unit={unit} sign />
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="card" aria-labelledby="safety-h">
          <div className="card-head"><h2 id="safety-h"><ShieldCheck aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Safety checklist</h2></div>
          <ul style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            <Check ok={wallet.encrypted} action={<Button size="sm" onClick={() => navigate('wallets')}>Encrypt</Button>}>Wallet is protected with a password</Check>
            <Check ok={settings?.tor.mode !== 'off'} action={<Button size="sm" onClick={() => navigate('settings')}>Turn on</Button>}>Tor hides your IP address</Check>
            <Check ok={settings?.node.backend !== 'remote_node' || !!node?.via_tor}>You use your own node</Check>
            <Check ok={!!settings?.ordinals.protect_inscriptions} action={<Button size="sm" onClick={() => navigate('settings')}>Protect</Button>}>Inscriptions are protected from accidental spending</Check>
            <Check ok={false} action={<Button size="sm" onClick={() => navigate('wallets')}>Back up</Button>}>Recent backup saved somewhere safe</Check>
          </ul>
          {wallet.inscription_count > 0 && (
            <div style={{ marginTop: '1rem' }}>
              <Button icon={<Gem aria-hidden="true" />} onClick={() => navigate('ordinals')}>View your {wallet.inscription_count} inscriptions</Button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
