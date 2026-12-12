import { useEffect, useRef, useState } from 'react';
import { Gauge, MemoryStick, Play, Square, Wand2 } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api, on } from '../../lib/api';
import { formatHashrate } from '../../lib/format';
import type { HugePageSetup, MinerStatus, MinerTuning, Placement, PoolStats, SweepSnapshot } from '../../lib/types';
import { Button, Callout, CopyButton, Field, Pill, Progress, Segmented } from '../../ui';

const pct = (v: number | null | undefined) => (v == null ? null : `${v > 0 ? '+' : ''}${v.toFixed(1)}%`);

/** Huge page state as a pill: what the scratchpads last got. */
function HugePagePill({ stats }: { stats: PoolStats | undefined }) {
  switch (stats?.hugepages) {
    case 'all': return <Pill kind="ok" tip={stats.hugepages_text ?? undefined}>2 MB pages: all scratchpads</Pill>;
    case 'partial': return <Pill kind="warn" tip={stats.hugepages_text ?? undefined}>2 MB pages: only some</Pill>;
    case 'none': return <Pill kind="warn" tip={stats.hugepages_text ?? undefined}>2 MB pages: not in use</Pill>;
    case 'off': return <Pill kind="info">2 MB pages: turned off</Pill>;
    default: return <Pill tip="Shown after the pool miner or a bench sweep has started">2 MB pages: not checked yet</Pill>;
  }
}

/**
 * CPU tuning with bsty-miner's own tools: the bench sweep (thread count and CPU list from
 * the processor's cores and L3 cache), thread placement, and huge pages.
 */
export function Tuning({ st, threads, setThreads, tuning, setTuning }: {
  st: MinerStatus | null;
  threads: number;
  setThreads: (n: number) => void;
  tuning: Omit<MinerTuning, 'threads'>;
  setTuning: (t: Omit<MinerTuning, 'threads'>) => void;
}) {
  const { settings, toast } = useApp();
  const [sweep, setSweep] = useState<SweepSnapshot | null>(null);
  const [stepSecs, setStepSecs] = useState(settings?.miner.sweep_step_secs ?? 15);
  const [setup, setSetup] = useState<HugePageSetup | null>(null);
  const [busy, setBusy] = useState<'' | 'sweep' | 'use' | 'setup'>('');
  const [listError, setListError] = useState<string | null>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    api.minerSweepStatus().then(setSweep).catch(() => undefined);
    const un = on<SweepSnapshot>('miner-sweep', setSweep);
    return () => { un.then((u) => u()); };
  }, []);

  const mining = !!st?.pool.running || !!st?.solo?.generate;
  const running = !!sweep?.running;
  const result = sweep?.result ?? null;
  const last = settings?.miner.last_sweep ?? null;
  // The pool miner's startup lines while it runs, otherwise what the sweep saw.
  const stats: PoolStats | undefined = st?.pool.running || !sweep?.stats.hugepages ? st?.pool.stats : sweep.stats;
  const done = sweep?.steps.filter((s) => !s.check).length ?? 0;
  const planned = sweep?.steps.find((s) => !s.check)?.steps ?? 0;

  const save = (next: Omit<MinerTuning, 'threads'>, delay = 400) => {
    setTuning(next);
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      api.minerTuningSave({ threads, ...next }).then(() => setListError(null)).catch((e) => setListError((e as { message: string }).message));
    }, delay);
  };

  const startSweep = async () => {
    setBusy('sweep');
    try {
      setSweep(await api.minerSweepStart({ step_secs: stepSecs, placement: tuning.placement, cpu_list: tuning.cpu_list.trim() || null, hugepages: tuning.hugepages }));
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy('');
    }
  };

  const useResult = async () => {
    setBusy('use');
    try {
      const t = await api.minerUseSweep();
      setThreads(t.threads);
      setTuning({ placement: t.placement, cpu_list: t.cpu_list, hugepages: t.hugepages });
      toast('success', `Mining will use ${t.threads} thread${t.threads === 1 ? '' : 's'}${t.cpu_list ? ` on CPUs ${t.cpu_list}` : ''}.`);
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy('');
    }
  };

  const runSetup = async () => {
    setBusy('setup');
    try { setSetup(await api.minerHugepageSetup(threads)); } catch (e) { toast('error', (e as { message: string }).message); } finally { setBusy(''); }
  };

  const estimateMin = Math.max(1, Math.round(((planned || 6) + 2) * (stepSecs + 3) / 60));

  return (
    <section className="card stack" aria-labelledby="m-tune" style={{ marginTop: '1rem' }}>
      <h2 id="m-tune"><Gauge aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Performance tuning</h2>
      <p className="small muted" style={{ margin: 0 }}>
        bsty-miner can measure how this processor mines fastest. Each thread needs a 2 MB scratchpad, so the best thread count depends on the L3 cache, not only on how many threads the CPU has.
        Placement, the CPU list and huge pages apply to pool mining; solo mining uses the node's built-in miner and only the thread count.
      </p>
      <div className="grid grid-2">
        <div className="stack" aria-live="polite">
          <h3 style={{ margin: 0 }}>Bench sweep</h3>
          <p className="small muted" style={{ margin: 0 }}>Tries thread counts and placements chosen from your CPU's cores and caches, then recommends the fastest. It uses every CPU for about {estimateMin} minute{estimateMin === 1 ? '' : 's'}, so mining must be stopped.</p>
          <Field label="Seconds per step" htmlFor="m-step" hint="Longer steps give steadier numbers.">
            <select id="m-step" className="select" value={stepSecs} disabled={running} onChange={(e) => setStepSecs(Number(e.target.value))}>
              <option value={8}>8 seconds (quicker, noisier)</option>
              <option value={15}>15 seconds (recommended)</option>
              <option value={30}>30 seconds (steadiest)</option>
            </select>
          </Field>
          <div className="btn-row">
            {running ? (
              <Button variant="danger" icon={<Square aria-hidden="true" />} onClick={() => api.minerSweepCancel().then(setSweep)}>Stop the sweep</Button>
            ) : (
              <Button variant="primary" icon={<Play aria-hidden="true" />} busy={busy === 'sweep'} disabled={mining || !st?.pool_binary_found} onClick={startSweep}
                tip={mining ? 'Stop mining first' : 'Measure thread placements with bsty-miner'}>Run bench sweep</Button>
            )}
          </div>
          {mining && !running && <p className="small muted" style={{ margin: 0 }}>Stop mining to run a sweep.</p>}
          {running && (
            <>
              <Progress value={planned ? done / (planned + 2) : 0.05} label="Bench sweep progress" />
              <p className="small muted" style={{ margin: 0 }}>{planned ? `Step ${Math.min(done + 1, planned)} of ${planned}, then checks at the best placement.` : 'Starting...'}</p>
            </>
          )}
          {!!sweep?.steps.length && (
            <ol className="small" style={{ margin: 0, paddingLeft: '1.25rem' }} aria-label="Measured placements">
              {sweep.steps.map((s, i) => (
                <li key={i}>{s.check ? 'Check: ' : ''}{s.label}: <strong>{formatHashrate(s.hashrate)}</strong> <span className="muted">({formatHashrate(s.per_thread)} per thread, CPUs {s.cpus})</span></li>
              ))}
            </ol>
          )}
          {sweep?.error && <Callout kind="caution" title="The sweep did not finish"><p>{sweep.error}</p></Callout>}
          {sweep?.cancelled && !running && <p className="small muted" style={{ margin: 0 }}>Sweep stopped.</p>}
          {result && !running && (
            <Callout kind="success" title={`Recommended: ${result.threads} thread${result.threads === 1 ? '' : 's'}${result.cpu_list ? ` on CPUs ${result.cpu_list}` : result.not_pinned ? ', not pinned' : ''}, ${formatHashrate(result.hashrate)}`}>
              <ul className="small" style={{ margin: '0 0 0.5rem', paddingLeft: '1.25rem' }}>
                {result.placement_label && <li>{result.placement_label}</li>}
                {result.scratchpad_note && <li>Scratchpads: {result.scratchpad_note}</li>}
                {pct(result.pinning_gain_pct) && <li>Pinning threads to CPUs is worth {pct(result.pinning_gain_pct)} here.</li>}
                {pct(result.hugepages_gain_pct) && <li>Huge pages are worth {pct(result.hugepages_gain_pct)} here.</li>}
                {result.fewer_threads_note && <li>{result.fewer_threads_note}</li>}
                {result.notes.map((n) => <li key={n}>{n}</li>)}
              </ul>
              <div className="btn-row">
                <Button variant="primary" icon={<Wand2 aria-hidden="true" />} busy={busy === 'use'} onClick={useResult}>Use these settings</Button>
              </div>
              <details>
                <summary>Run bsty-miner yourself</summary>
                <p className="small muted">The same settings as a command line, for a separate mining computer or a script:</p>
                <pre className="log" tabIndex={0} aria-label="Launch command" style={{ whiteSpace: 'pre-wrap' }}>{result.launch_command}</pre>
                <CopyButton text={result.launch_command} label="Copy command" size="sm" />
              </details>
            </Callout>
          )}
          {!result && !running && last && (
            <p className="small muted" style={{ margin: 0 }}>Last applied: {last.threads} threads{last.cpu_list ? ` on CPUs ${last.cpu_list}` : ''}, {formatHashrate(last.hashrate)}{last.measured_at ? `, measured ${new Date(last.measured_at * 1000).toLocaleDateString()}` : ''}.</p>
          )}
        </div>

        <div className="stack">
          <h3 style={{ margin: 0 }}>Placement and memory</h3>
          <div className="field">
            <span className="label" aria-hidden="true">Thread placement</span>
            <Segmented<Placement>
              label="Thread placement"
              value={tuning.placement}
              onChange={(p) => save({ ...tuning, placement: p }, 0)}
              options={[
                { id: 'physical', label: 'Physical cores first', tip: 'One thread per core first (P-cores first on hybrid CPUs, spread over CCDs), then SMT siblings. Fastest on most CPUs.' },
                { id: 'smt', label: 'SMT siblings first', tip: 'Both threads of a core before the next core: the same thread count on fewer cores, leaving whole cores free.' },
                { id: 'os', label: 'Let the system decide', tip: 'No pinning: the operating system moves threads between CPUs.' },
              ]}
            />
          </div>
          <Field label="CPU list (optional)" htmlFor="m-cpus" error={listError} hint="Pin thread 1 to the first CPU listed, and so on, for example 0-7. Empty uses the placement above.">
            <input id="m-cpus" className="input mono" value={tuning.cpu_list} spellCheck={false} autoComplete="off" placeholder="0-7"
              onChange={(e) => save({ ...tuning, cpu_list: e.target.value }, 800)} />
          </Field>
          <label className="check">
            <input type="checkbox" checked={tuning.hugepages} onChange={(e) => save({ ...tuning, hugepages: e.target.checked }, 0)} />
            <span>Use 2 MB pages for the scratchpads (huge pages)</span>
          </label>
          <div className="row"><MemoryStick aria-hidden="true" /><HugePagePill stats={stats} /></div>
          {stats?.cpu_summary && <p className="small muted" style={{ margin: 0 }}>CPU: {stats.cpu_summary}</p>}
          {stats?.memory && <p className="small muted" style={{ margin: 0 }}>Scratchpad memory: {stats.memory}</p>}
          {stats?.over_l3 && (
            <Callout kind="caution" title="The scratchpads do not fit in the L3 cache">
              <p>Fewer threads may hash faster{stats.l3_suggested_threads ? `, for example ${stats.l3_suggested_threads}` : ''}. A bench sweep measures it.</p>
              {stats.l3_suggested_threads && stats.l3_suggested_threads !== threads && (
                <Button size="sm" onClick={() => setThreads(stats.l3_suggested_threads!)}>Use {stats.l3_suggested_threads} threads</Button>
              )}
            </Callout>
          )}
          {(stats?.hugepages === 'none' || stats?.hugepages === 'partial') && (
            <Callout kind="caution" title="Huge pages would raise the hashrate">
              {stats.hugepages_why && <p>{stats.hugepages_why}</p>}
              {stats.hugepages_fix && (
                <>
                  <p>Fix:</p>
                  <pre className="log" tabIndex={0} aria-label="Huge page fix command" style={{ whiteSpace: 'pre-wrap' }}>{stats.hugepages_fix}</pre>
                  <CopyButton text={stats.hugepages_fix} label="Copy fix" size="sm" />
                </>
              )}
            </Callout>
          )}
          <div>
            <Button icon={<MemoryStick aria-hidden="true" />} busy={busy === 'setup'} disabled={!st?.pool_binary_found} onClick={runSetup}
              tip="Shows the huge page steps for this computer and tests an allocation. If the wallet runs with administrator (root) rights, bsty-miner also applies them.">Huge page setup</Button>
          </div>
          {setup && (
            <div className="stack" style={{ gap: '0.5rem' }}>
              {setup.changed && <Callout kind="success"><p>bsty-miner changed the system setting. Restart pool mining to use it.</p></Callout>}
              {setup.test_total != null && <p className="small" style={{ margin: 0 }}>Test: {setup.test_huge} of {setup.test_total} scratchpads got 2 MB pages.</p>}
              <pre className="log" tabIndex={0} style={{ whiteSpace: 'pre-wrap' }} aria-label="Huge page setup steps">{setup.output}</pre>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
