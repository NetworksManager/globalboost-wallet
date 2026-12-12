import { useEffect, useMemo, useState } from 'react';
import { Cpu, Pickaxe, Play, Server, Square, Users, Wallet } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api, on } from '../../lib/api';
import { decodeAddress } from '../../lib/bsty/address';
import { PARAMS } from '../../lib/bsty/params';
import { formatDuration, formatHashrate, shortId } from '../../lib/format';
import type { MinerStatus, MinerTuning, PoolSnapshot, WalletAddress } from '../../lib/types';
import { Button, Callout, Field, PageHead, Pill, Segmented } from '../../ui';
import { Tuning } from './Tuning';

type Payout = 'new' | 'wallet' | 'other';

const bsty = (v: number | null | undefined, digits = 2) =>
  v == null ? '...' : `${v.toLocaleString(undefined, { minimumFractionDigits: digits, maximumFractionDigits: digits })} BSTY`;

/** Where solo mining rewards go: a new wallet address, one already in the wallet, or any address. */
function PayoutPicker({ mode, setMode, picked, setPicked, other, setOther, addresses, walletOpen, network }: {
  mode: Payout; setMode: (m: Payout) => void; picked: string; setPicked: (a: string) => void; other: string; setOther: (a: string) => void;
  addresses: WalletAddress[] | null; walletOpen: boolean; network: keyof typeof PARAMS;
}) {
  const otherError = useMemo(() => {
    if (!other.trim()) return null;
    try { decodeAddress(other.trim(), PARAMS[network]); return null; } catch (e) { return (e as Error).message; }
  }, [other, network]);
  return (
    <div className="stack" style={{ gap: '0.75rem' }}>
      <div className="field">
        <span className="label" aria-hidden="true">Pay rewards to</span>
        <Segmented<Payout>
          label="Pay rewards to"
          value={mode}
          onChange={setMode}
          options={[
            { id: 'new', label: 'New wallet address', tip: 'Makes a new address in the open wallet, labelled Mining. Your wallet can stay locked.' },
            { id: 'wallet', label: 'Address in this wallet', tip: 'Pick one of the open wallet\'s addresses' },
            { id: 'other', label: 'Another address', tip: 'Any BSTY address, for example on a hardware wallet' },
          ]}
        />
      </div>
      {mode !== 'other' && !walletOpen && <Callout kind="caution"><p>Open a wallet first, or choose Another address.</p></Callout>}
      {mode === 'wallet' && walletOpen && (
        <Field label="Wallet address" htmlFor="m-pick" hint="Labels you gave addresses are shown first.">
          <select id="m-pick" className="select mono" value={picked} onChange={(e) => setPicked(e.target.value)}>
            <option value="">Choose an address</option>
            {(addresses ?? []).map((a) => (
              <option key={a.address} value={a.address}>{a.label ? `${a.label}: ` : ''}{shortId(a.address, 10)}</option>
            ))}
          </select>
        </Field>
      )}
      {mode === 'other' && (
        <Field label="BSTY address" htmlFor="m-addr" error={otherError} ok={other.trim() && !otherError ? 'Valid BSTY address' : null}>
          <input id="m-addr" className="input mono" value={other} spellCheck={false} autoComplete="off" onChange={(e) => setOther(e.target.value)} />
        </Field>
      )}
    </div>
  );
}

export function Miner() {
  const { navigate, settings, toast, node, wallet, info } = useApp();
  const [mode, setMode] = useState<'solo' | 'pool'>('solo');
  const [st, setSt] = useState<MinerStatus | null>(null);
  const [threads, setThreads] = useState(settings?.miner.threads ?? 2);
  const [payout, setPayout] = useState<Payout>('new');
  const [picked, setPicked] = useState('');
  const [other, setOther] = useState('');
  const [addresses, setAddresses] = useState<WalletAddress[] | null>(null);
  const [pool, setPool] = useState({ url: settings?.miner.pool_url ?? '', user: settings?.miner.pool_user ?? '', password: settings?.miner.pool_password || 'x' });
  const [tuning, setTuning] = useState<Omit<MinerTuning, 'threads'>>({
    placement: settings?.miner.placement ?? 'physical', cpu_list: settings?.miner.cpu_list ?? '', hugepages: settings?.miner.hugepages ?? true,
  });
  const [busy, setBusy] = useState(false);
  const network = (settings?.node.network ?? 'mainnet') as keyof typeof PARAMS;

  const refresh = () => api.minerStatus().then(setSt).catch(() => undefined);
  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 3000);
    const un = on<PoolSnapshot>('pool-miner', (p) => setSt((s) => (s ? { ...s, pool: p } : s)));
    return () => { clearInterval(t); un.then((u) => u()); };
  }, []);
  useEffect(() => {
    if (wallet) api.listAddresses().then(setAddresses).catch(() => setAddresses([]));
    else setAddresses(null);
  }, [wallet?.name]);

  const solo = st?.solo;
  const soloOn = !!solo?.generate;
  const poolOn = !!st?.pool.running;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    try { await fn(); toast('success', ok); refresh(); } catch (e) { toast('error', (e as { message: string }).message); } finally { setBusy(false); }
  };

  const payoutAddress = payout === 'new' ? undefined : payout === 'wallet' ? picked : other.trim();
  const payoutReady = payout === 'new' ? !!wallet : payout === 'wallet' ? !!picked : (() => {
    try { decodeAddress(other.trim(), PARAMS[network]); return true; } catch { return false; }
  })();
  const builtIn = settings?.node.backend === 'bundled_node';

  const startSolo = () => act(async () => {
    const paid = await api.soloStart(threads, payoutAddress);
    toast('info', `Mining pays to ${shortId(paid, 10)}.`);
  }, 'Solo mining started.');

  const poolUserFromWallet = async () => {
    try {
      const a = await api.newAddress('Pool mining', 'bech32');
      setPool((p) => ({ ...p, user: `${a.address}.wallet` }));
      toast('success', 'Filled in a new address from this wallet, labelled Pool mining.');
    } catch (e) {
      toast('error', (e as { message: string }).message);
    }
  };

  return (
    <>
      <PageHead
        title="Miner"
        intro="Mine BSTY with your computer's processor. The optimized yescrypt miner is included with the wallet: nothing to download. Mining uses a lot of power and makes the computer warm; fewer threads keep it cooler and quieter."
        helpTopic="mining"
        onHelp={(t) => navigate('help', { helpTopic: t })}
      />
      <div className="row" style={{ marginBottom: '1rem' }}>
        <Segmented label="Mining mode" value={mode} onChange={setMode} options={[
          { id: 'solo', label: 'Solo (whole blocks to you)', tip: 'Your node builds blocks. You keep the full reward, but finding one can take a long time.' },
          { id: 'pool', label: 'Pool (smaller, steadier payouts)', tip: 'Work with other miners through a pool, using the included bsty-miner.' },
        ]} />
      </div>
      {info?.platform === 'windows' && (
        <Callout kind="info" title="If Windows Security warns about the miner">
          <p>Windows flags CPU miners as "potentially unwanted apps". The included miner is part of the wallet, built from GlobalBoost's open source code. If mining does not start, allow it in Windows Security &gt; Protection history.</p>
        </Callout>
      )}
      <div className="grid grid-2" style={{ marginTop: info?.platform === 'windows' ? '1rem' : 0 }}>
        <section className="card stack" aria-labelledby="m-set">
          <h2 id="m-set"><Cpu aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Settings</h2>
          <Field label={`CPU threads: ${threads} of ${st?.cpus ?? '?'}`} htmlFor="m-threads" hint="The bench sweep below finds the fastest count for this processor. Fewer threads keep the computer cooler and responsive.">
            <input id="m-threads" type="range" min={1} max={st?.cpus ?? 8} value={threads} onChange={(e) => setThreads(Number(e.target.value))} style={{ width: '100%', minHeight: '2rem' }} />
          </Field>
          {mode === 'solo' ? (
            <>
              {!node?.connected && (
                <Callout kind="caution" title={node?.starting ? 'The node is starting' : 'Solo mining needs your node'}>
                  <p>{node?.starting ? `${node.starting}. Solo mining can start once the node is ready.` : 'The node builds the blocks you mine.'}</p>
                  <Button icon={<Server aria-hidden="true" />} onClick={() => navigate(builtIn ? 'node' : 'settings')}>{builtIn ? 'Open Node' : 'Connection settings'}</Button>
                </Callout>
              )}
              {node?.connected && st?.node_syncing && <Callout kind="info"><p>The node is still downloading the blockchain. Solo mining waits until it is up to date, so blocks you find count.</p></Callout>}
              {st && !st.solo_supported && node?.connected && <Callout kind="caution" title="Update your node"><p>Solo mining from the wallet needs GlobalBoost Core 25.1 or newer. The built-in node has it.</p></Callout>}
              <PayoutPicker mode={payout} setMode={setPayout} picked={picked} setPicked={setPicked} other={other} setOther={setOther} addresses={addresses} walletOpen={!!wallet} network={network} />
              <div className="btn-row">
                {soloOn ? (
                  <Button variant="danger" size="lg" icon={<Square aria-hidden="true" />} busy={busy} onClick={() => act(() => api.soloStop(), 'Mining stopped.')}>Stop mining</Button>
                ) : (
                  <Button variant="primary" size="lg" icon={<Play aria-hidden="true" />} busy={busy} disabled={!st?.solo_supported || !payoutReady || !!st?.sweep_running} onClick={startSolo}>Start solo mining</Button>
                )}
              </div>
              <p className="small muted" style={{ margin: 0 }}>Your wallet can stay locked while mining. Rewards can be spent after 100 confirmations.</p>
            </>
          ) : (
            <>
              {st && !st.pool_binary_found && <Callout kind="caution" title="Miner not included"><p>This copy of the wallet does not include bsty-miner. The official release on github.com/GlobalBoost/globalboost-wallet includes it.</p></Callout>}
              <Field label="Pool address" htmlFor="m-url" hint="From your pool's getting-started page, for example stratum+tcp://pool.example.com:3333"><input id="m-url" className="input mono" value={pool.url} onChange={(e) => setPool({ ...pool, url: e.target.value })} /></Field>
              <Field label="User name" htmlFor="m-user" hint="Usually the BSTY address the pool pays to, then .workername">
                <input id="m-user" className="input mono" value={pool.user} onChange={(e) => setPool({ ...pool, user: e.target.value })} />
              </Field>
              <div>
                <Button size="sm" icon={<Wallet aria-hidden="true" />} disabled={!wallet} onClick={poolUserFromWallet} tip="Fills in a new address from the open wallet, so the pool pays into it">Use an address from this wallet</Button>
              </div>
              <Field label="Password" htmlFor="m-pass" hint="Often just x, or pool options."><input id="m-pass" className="input mono" value={pool.password} onChange={(e) => setPool({ ...pool, password: e.target.value })} /></Field>
              {settings?.tor.mode !== 'off' && <Callout kind="info"><p>Pool mining connects directly to the pool, not through Tor. The pool sees your IP address.</p></Callout>}
              <div className="btn-row">
                {poolOn ? (
                  <Button variant="danger" size="lg" icon={<Square aria-hidden="true" />} busy={busy} onClick={() => act(() => api.poolStop(), 'Pool mining stopped.')}>Stop mining</Button>
                ) : (
                  <Button variant="primary" size="lg" icon={<Users aria-hidden="true" />} busy={busy} disabled={!pool.url || !pool.user || !st?.pool_binary_found || !!st?.sweep_running}
                    onClick={() => act(() => api.poolStart({ ...pool, threads, cpu_priority: 0, tls_verify: true, placement: tuning.placement, cpu_list: tuning.cpu_list.trim() || null, hugepages: tuning.hugepages }), 'Connecting to the pool...')}>Start pool mining</Button>
                )}
              </div>
            </>
          )}
        </section>

        <section className="card stack" aria-labelledby="m-stat" aria-live="polite">
          <h2 id="m-stat"><Pickaxe aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Status</h2>
          {mode === 'solo' ? (
            <>
              <div className="row">
                <Pill kind={soloOn && solo?.state === 'mining' ? 'ok' : soloOn ? 'info' : undefined}>{st?.solo_state_text ?? 'Stopped'}</Pill>
                {solo?.codepath && <Pill kind="info" tip="The optimized code path picked for this processor">{solo.codepath} / {solo.sha256}</Pill>}
              </div>
              {soloOn && solo?.address && <p className="small muted mono" style={{ margin: 0 }}>Paying to {shortId(solo.address, 12)}</p>}
              <div className="grid grid-2">
                <div className="stat"><span className="stat-label">Your hashrate</span><span className="stat-value">{formatHashrate(solo?.hashespersec ?? 0)}</span></div>
                <div className="stat"><span className="stat-label">Network hashrate</span><span className="stat-value">{formatHashrate(st?.network_hashrate ?? 0)}</span></div>
                <div className="stat"><span className="stat-label">Blocks found</span><span className="stat-value">{solo?.blocksfound ?? 0}</span></div>
                <div className="stat"><span className="stat-label">Average time to a block</span><span className="stat-value">{st?.expected_block_secs ? formatDuration(st.expected_block_secs) : '...'}</span></div>
                <div className="stat"><span className="stat-label">Estimated per day</span><span className="stat-value">{soloOn ? bsty(st?.solo_bsty_per_day) : '...'}</span></div>
                <div className="stat"><span className="stat-label">Block reward</span><span className="stat-value">{bsty(st?.block_reward, 0)}</span></div>
              </div>
              <p className="small muted" style={{ margin: 0 }}>Solo mining is luck. The estimate is a long-run average: you may wait a long time, then find several blocks close together.</p>
              <details open={soloOn}>
                <summary>Miner log</summary>
                <pre className="log" tabIndex={0} aria-label="Solo miner log">{(st?.solo_log ?? []).join('\n') || 'Nothing yet. The node logs when mining starts, stops and finds a block.'}</pre>
              </details>
            </>
          ) : (
            <>
              <div className="row">
                <Pill kind={st?.pool.stats.connected ? 'ok' : poolOn ? 'warn' : undefined}>{st?.pool.stats.connected ? 'Connected' : poolOn ? 'Connecting' : 'Stopped'}</Pill>
                {st?.pool.stats.code_path && <Pill kind="info">{st.pool.stats.code_path}</Pill>}
                {poolOn && st?.pool.stats.hugepages === 'all' && <Pill kind="ok" tip={st.pool.stats.hugepages_text ?? undefined}>2 MB pages</Pill>}
                {poolOn && (st?.pool.stats.hugepages === 'none' || st?.pool.stats.hugepages === 'partial') && <Pill kind="warn" tip="See Performance tuning below">Huge pages missing</Pill>}
              </div>
              <div className="grid grid-2">
                <div className="stat"><span className="stat-label">Hashrate</span><span className="stat-value">{formatHashrate(st?.pool.stats.hashrate ?? 0)}</span></div>
                <div className="stat"><span className="stat-label">Accepted shares</span><span className="stat-value">{st?.pool.stats.accepted ?? 0} / {st?.pool.stats.submitted ?? 0}</span></div>
                <div className="stat"><span className="stat-label">Efficiency</span><span className="stat-value">{st?.pool.stats.efficiency != null ? `${st.pool.stats.efficiency}%` : '...'}</span></div>
                <div className="stat"><span className="stat-label">Estimated per day</span><span className="stat-value">{poolOn ? bsty(st?.pool_bsty_per_day) : '...'}</span></div>
              </div>
              <p className="small muted" style={{ margin: 0 }}>The estimate is before the pool's fee{node?.connected ? '' : ' and needs your node for the network hashrate'}. The pool decides when it pays out.</p>
              {st?.pool.stats.last_error && <Callout kind="caution"><p>{st.pool.stats.last_error}</p></Callout>}
              <details open={poolOn}><summary>Miner log</summary><pre className="log" tabIndex={0} aria-label="Pool miner log">{(st?.pool.log_tail ?? []).join('\n') || 'No output yet.'}</pre></details>
            </>
          )}
        </section>
      </div>
      <Tuning st={st} threads={threads} setThreads={setThreads} tuning={tuning} setTuning={setTuning} />
    </>
  );
}
