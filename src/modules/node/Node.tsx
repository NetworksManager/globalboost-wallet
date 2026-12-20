import { useEffect, useState } from 'react';
import { HardDrive, Play, Power, RefreshCw, Server, ShieldCheck, Square, Wrench } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { formatBytes, formatDuration } from '../../lib/format';
import type { NodeDetails } from '../../lib/types';
import { Button, Callout, PageHead, Pill, Progress } from '../../ui';

const STORAGE = [
  { mib: 2048, title: 'About 2 GB (recommended)', desc: 'Keeps recent blocks only. The node still checks every block.' },
  { mib: 5120, title: 'About 5 GB', desc: 'More history on hand, still small.' },
  { mib: 0, title: 'Every block', desc: 'Needed to restore an old wallet backup or import an old paper wallet with its history. Uses the most space.' },
];

const STATE_PILL: Record<NodeDetails['state'], { kind: 'ok' | 'warn' | 'bad' | 'info' | undefined; text: string }> = {
  running: { kind: 'ok', text: 'Running' },
  starting: { kind: 'info', text: 'Starting' },
  stopping: { kind: 'info', text: 'Stopping' },
  stopped: { kind: 'warn', text: 'Stopped' },
  failed: { kind: 'bad', text: 'Stopped with a problem' },
};

/** The built-in node: what it is, how it is doing, and its few settings. */
export function NodeView() {
  const { navigate, toast, settings, reconnect, refreshNode, refreshWallet } = useApp();
  const [d, setD] = useState<NodeDetails | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = () => api.nodeDetails().then(setD).catch(() => undefined);
  useEffect(() => {
    load();
    const t = setInterval(load, 3000);
    return () => clearInterval(t);
  }, []);

  const act = async (key: string, fn: () => Promise<unknown>, ok?: string) => {
    setBusy(key);
    try {
      await fn();
      if (ok) toast('success', ok);
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(null);
      load();
      refreshNode();
      refreshWallet();
    }
  };

  const start = () => act('start', async () => { await api.startBundledNode(); await reconnect(); }, 'Built-in node starting.');
  const stop = () => act('stop', () => api.stopBundledNode(), 'Built-in node stopped.');
  const restart = (rebuild = false) =>
    act(rebuild ? 'rebuild' : 'restart', async () => { await api.restartBundledNode(rebuild); await reconnect(); },
      rebuild ? 'Rebuilding the node database. This downloads blocks again and can take a while.' : 'Built-in node restarting.');

  const head = (
    <PageHead
      title="Node"
      intro="Your wallet's own GlobalBoost node. It downloads the blockchain and checks every block and payment itself, so you do not have to trust anyone else. It is included with the wallet: there is nothing else to install."
      helpTopic="node"
      onHelp={(t) => navigate('help', { helpTopic: t })}
    />
  );
  if (!d) return <>{head}<div className="skeleton" style={{ height: '12rem' }} /></>;

  if (!d.included) {
    return (
      <>
        {head}
        <Callout kind="caution" title="The built-in node is missing">
          <p>The node program (globalboostd) was not found next to the wallet. Install the wallet from the official download on globalboost.ai, which includes it. If it goes missing again, your antivirus may have removed it: on Windows, check Windows Security &gt; Protection history. You can also use GlobalBoost Core you run yourself in Settings &gt; Connection.</p>
          <Button onClick={() => navigate('settings')}>Connection settings</Button>
        </Callout>
      </>
    );
  }

  const active = d.state === 'running' || d.state === 'starting';
  const pill = STATE_PILL[d.state];
  const torWanted = settings?.tor.mode !== 'off';
  const torMismatch = d.state === 'running' && torWanted !== d.tor;
  const needsRebuild = d.state === 'failed' && /Rebuild/.test(d.message ?? '');

  return (
    <>
      {head}
      {!d.in_use && (
        <Callout kind="info" title="The wallet uses another node right now">
          <p>You chose {settings?.node.backend === 'remote_node' ? 'a node elsewhere' : 'GlobalBoost Core on this computer'} in Settings. Switch to the built-in node to have everything in one app.</p>
          <Button variant="primary" icon={<Play aria-hidden="true" />} busy={busy === 'start'} onClick={start}>Use the built-in node</Button>
        </Callout>
      )}

      <div className="grid grid-2" style={{ marginTop: d.in_use ? 0 : '1.5rem' }}>
        <section className="card stack" aria-labelledby="node-st-h" aria-live="polite">
          <div className="card-head">
            <h2 id="node-st-h"><Server aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Status</h2>
            <Pill kind={pill.kind} icon={d.state === 'starting' || d.state === 'stopping' ? <span className="spinner" aria-hidden="true" /> : undefined}>{pill.text}</Pill>
          </div>
          {d.state === 'starting' && <p className="muted" style={{ margin: 0 }}>{d.message ?? 'Starting the node'}. This takes a moment, longer the first time.</p>}
          {d.state === 'failed' && (
            <Callout kind="danger" title="The node stopped">
              <p>{d.message}</p>
            </Callout>
          )}
          {d.state === 'stopped' && d.in_use && <p className="muted" style={{ margin: 0 }}>The wallet cannot see balances or send until the node runs. It also starts by itself the next time the wallet opens.</p>}
          {d.state === 'running' && (
            <div>
              <div className="row">
                <strong>{d.syncing ? 'Downloading and checking blocks' : 'Up to date'}</strong>
                <span className="spacer" />
                <span className="num">{(d.progress * 100).toFixed(2)}%</span>
              </div>
              <Progress value={d.progress} label="Blockchain download progress" />
              {d.syncing && <p className="small muted" style={{ margin: '0.5rem 0 0' }}>The first download takes a while. You can use the wallet meanwhile; balances fill in as the node catches up.</p>}
            </div>
          )}
          <dl className="kv">
            <dt>Block height</dt><dd className="num">{d.state === 'running' ? `${d.blocks.toLocaleString()}${d.headers > d.blocks ? ` of ${d.headers.toLocaleString()}` : ''}` : '...'}</dd>
            <dt>Connections</dt><dd>{d.state === 'running' ? `${d.peers} ${d.peers === 1 ? 'peer' : 'peers'}` : '...'}{d.state === 'running' && d.peers === 0 ? ' (looking for peers)' : ''}</dd>
            <dt>Privacy</dt><dd>{d.tor ? 'Connects through Tor' : 'Connects directly'}</dd>
            <dt>Disk used</dt><dd className="num">{formatBytes(d.disk_bytes)}</dd>
            <dt>Running for</dt><dd>{d.uptime_secs ? formatDuration(d.uptime_secs) : '...'}</dd>
            {d.version && <><dt>Version</dt><dd>{d.version}</dd></>}
          </dl>
          <div className="btn-row">
            {active ? (
              <>
                <Button size="lg" icon={<Square aria-hidden="true" />} busy={busy === 'stop'} onClick={stop} tip="Shuts the node down cleanly. The wallet cannot see balances while it is stopped.">Stop</Button>
                <Button size="lg" icon={<RefreshCw aria-hidden="true" />} busy={busy === 'restart'} onClick={() => restart()}>Restart</Button>
              </>
            ) : (
              <Button variant="primary" size="lg" icon={<Power aria-hidden="true" />} busy={busy === 'start'} onClick={start}>{d.state === 'failed' ? 'Try again' : 'Start the node'}</Button>
            )}
            {needsRebuild && (
              <Button icon={<Wrench aria-hidden="true" />} busy={busy === 'rebuild'} onClick={() => restart(true)} tip="Checks every block again and downloads old ones. Repairs a damaged database.">Rebuild</Button>
            )}
          </div>
          {torMismatch && (
            <Callout kind="caution" title="Restart to apply your Tor setting">
              <p>{torWanted ? 'Tor is on, but the node started before that and connects directly.' : 'Tor is off now, but the node still uses it.'} Restart the node to apply the change.</p>
            </Callout>
          )}
          {!torWanted && (
            <p className="small muted" style={{ margin: 0 }}>Other nodes see your IP address. Turn on Tor in Settings &gt; Privacy to hide it.</p>
          )}
        </section>

        <section className="card stack" aria-labelledby="node-disk-h">
          <h2 id="node-disk-h"><HardDrive aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Disk space</h2>
          <p className="muted" style={{ margin: 0 }}>How many old blocks to keep. Every choice checks the whole blockchain; keeping fewer old blocks only saves space.</p>
          <div role="radiogroup" aria-label="Old blocks to keep" className="choice-grid" style={{ gridTemplateColumns: '1fr' }}>
            {STORAGE.map((o) => (
              <button
                key={o.mib}
                type="button"
                role="radio"
                aria-checked={d.prune_mib === o.mib || (o.mib === 2048 && d.prune_mib > 0 && d.prune_mib < 5120) || (o.mib === 5120 && d.prune_mib >= 5120)}
                className="choice"
                disabled={!!busy}
                onClick={() => {
                  if (o.mib === d.prune_mib) return;
                  const back = d.prune_mib > 0 && o.mib === 0;
                  void act('storage', () => api.setNodeStorage(o.mib),
                    back ? 'Saved. The node rebuilds its database to keep every block; this downloads blocks again.' : 'Saved. The node restarts with the new setting.');
                }}
              >
                <strong>{o.title}</strong>
                <span>{o.desc}</span>
              </button>
            ))}
          </div>
          <dl className="kv">
            <dt>Data folder</dt><dd className="mono small" style={{ overflowWrap: 'anywhere' }}>{d.datadir}</dd>
          </dl>
          <details>
            <summary>What is a node?</summary>
            <p>A node is a program that keeps a copy of the GlobalBoost blockchain and checks it by the network's rules. Your wallet asks your own node about balances and sends payments through it, so no outside server learns your addresses or can show you wrong balances.</p>
            <p>The built-in node starts when the wallet opens and stops when it closes. You do not need to install GlobalBoost-Y separately. If you already run GlobalBoost Core, you can keep using it in Settings &gt; Connection.</p>
          </details>
        </section>
      </div>

      <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="node-log-h">
        <h2 id="node-log-h"><ShieldCheck aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Node log</h2>
        <details open={d.state === 'failed'}>
          <summary>Show the last lines of the node's log</summary>
          <pre className="log">{d.log_tail.join('\n') || 'No log yet.'}</pre>
        </details>
      </section>
    </>
  );
}
