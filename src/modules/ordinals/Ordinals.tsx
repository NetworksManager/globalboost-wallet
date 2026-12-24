import { useEffect, useState } from 'react';
import { Activity, ArrowRight, Gem, Images, ListChecks, PenTool, RefreshCw, Send as SendIcon, Share2, ShieldCheck, ShoppingCart, Tag, Wallet } from 'lucide-react';
import { useApp, type MarketHandoff } from '../../lib/appstate';
import { api } from '../../lib/api';
import { decodeAddress } from '../../lib/bsty/address';
import { PARAMS } from '../../lib/bsty/params';
import { dateTime, formatAmount, formatBytes, shortId, timeAgo } from '../../lib/format';
import { useLoad } from '../../lib/useLoad';
import { SEALED_CONTENT_TYPE, type InscriptionCard, type Network, type TransferPlan } from '../../lib/types';
import { Button, Callout, Chunked, CopyButton, Dialog, Empty, Field, PageHead, Pill, Segmented, TabPanel, Tabs } from '../../ui';
import { InscriptionContent } from './Viewer';
import { BuyTab } from './Buy';
import { SellTab } from './Sell';
import { CreatedTab, InscribeTab, UnsealPanel } from './Inscribe';

type Tab = 'mine' | 'inscribe' | 'created' | 'sell' | 'buy' | 'gallery' | 'mempool';

const numberLabel = (c: InscriptionCard) => (c.local ? 'New' : `#${c.number.toLocaleString()}`);

/** Private notes are for the people who can open them, so they are not put up for sale. */
const canSell = (c: InscriptionCard) => c.contentType !== SEALED_CONTENT_TYPE;

function Card({ c, onOpen, onSell }: { c: InscriptionCard; onOpen: (c: InscriptionCard) => void; onSell?: (id: string) => void }) {
  const open = (
    <button className="ins-card" onClick={() => onOpen(c)}>
      <div className="ins-thumb"><InscriptionContent id={c.id} kind={c.kind} number={c.number} contentLength={c.contentLength} contentType={c.contentType} compact /></div>
      <div className="ins-meta">
        <strong><span className="sr-only">Open inscription </span>{numberLabel(c)}</strong>
        <span className="small muted">{c.contentType === SEALED_CONTENT_TYPE ? 'Private note' : c.contentType ?? c.kind}</span>
        {c.local && <span className="small faint">Not on the Ordinals server yet</span>}
        {c.genesisTime && <span className="small faint">{timeAgo(c.genesisTime)}</span>}
      </div>
    </button>
  );
  if (!onSell || !canSell(c)) return open;
  return (
    <div className="ins-item">
      {open}
      <Button size="sm" icon={<Tag aria-hidden="true" />} aria-label={`List for sale: inscription ${numberLabel(c)}`} onClick={() => onSell(c.id)}>List for sale</Button>
    </div>
  );
}

function SendInscription({ card, onClose }: { card: InscriptionCard; onClose: () => void }) {
  const { settings, openEditor, toast } = useApp();
  const network = (settings?.node.network ?? 'mainnet') as Network;
  const [to, setTo] = useState('');
  const [rate, setRate] = useState('2');
  const [plan, setPlan] = useState<TransferPlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  let addrErr: string | null = null;
  let notTaproot = false;
  if (to.trim()) {
    try {
      notTaproot = decodeAddress(to.trim(), PARAMS[network]).kind !== 'p2tr';
    } catch (e) {
      addrErr = (e as Error).message;
    }
  }
  return (
    <Dialog
      title={`Send inscription ${numberLabel(card)}`}
      onClose={onClose}
      wide
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          {!plan ? (
            <Button variant="primary" busy={busy} disabled={!to.trim() || !!addrErr} icon={<ArrowRight aria-hidden="true" />} onClick={async () => {
              setBusy(true); setErr(null);
              try { setPlan(await api.ordPlanTransfer(card.id, to.trim(), Number(rate) || 1)); } catch (e) { setErr((e as { message: string }).message); } finally { setBusy(false); }
            }}>Prepare transfer</Button>
          ) : (
            <Button variant="primary" busy={busy} icon={<ArrowRight aria-hidden="true" />} onClick={async () => {
              setBusy(true); setErr(null);
              try { const v = await api.ordBuildTransfer(plan); onClose(); toast('info', 'Review and sign the inscription transfer.'); openEditor(v); } catch (e) { setErr((e as { message: string }).message); } finally { setBusy(false); }
            }}>Review and sign</Button>
          )}
        </>
      }
    >
      <div className="grid grid-2">
        <div className="ins-thumb" style={{ borderRadius: 12, border: '1px solid var(--border)', maxHeight: 280 }}><InscriptionContent id={card.id} kind={card.kind} number={card.number} contentType={card.contentType} compact /></div>
        <div className="stack">
          <Field label="Recipient address" htmlFor="ins-to" error={addrErr} hint="Use the recipient's Ordinals (Taproot, gb1p...) address.">
            <input id="ins-to" className="input mono" value={to} onChange={(e) => { setTo(e.target.value); setPlan(null); }} />
          </Field>
          {notTaproot && <Callout kind="caution"><p>This is not a Taproot address. Make sure the recipient's wallet understands inscriptions, or it may spend it by accident.</p></Callout>}
          <Field label="Fee rate" htmlFor="ins-fee">
            <div className="input-group" style={{ maxWidth: '14rem' }}><input id="ins-fee" className="input num" value={rate} onChange={(e) => { setRate(e.target.value); setPlan(null); }} /><span className="input-suffix">boost/vB</span></div>
          </Field>
        </div>
      </div>
      {plan && (plan.also_moves ?? []).length > 0 && (
        <Callout kind="caution" title="Other inscriptions travel along">
          <p>This coin also holds {plan.also_moves!.length} other inscription{plan.also_moves!.length === 1 ? '' : 's'} ({plan.also_moves!.map((i) => shortId(i, 6)).join(', ')}). They go to the same recipient. Several inscriptions on one boost cannot be separated.</p>
        </Callout>
      )}
      {plan && (
        <section aria-label="Transfer plan">
          <h3>How the inscription moves</h3>
          <ol>
            {plan.outputs.map((o, i) => (
              <li key={i} style={{ marginBottom: '0.5rem' }}>
                <strong>{o.role === 'recipient' ? 'Recipient receives the inscription' : o.role === 'padding' ? 'Boosts before the inscription come back to you' : 'Change back to you'}</strong>: {formatAmount(o.value, 'BSTY')}
                {o.role === 'recipient' && <div className="small"><Chunked value={o.address} /></div>}
              </li>
            ))}
          </ol>
          <p>Fee: <strong>{formatAmount(plan.fee, 'BSTY')}</strong> for about {plan.vsize} vB. The inscription is the first input, so it lands exactly in the recipient output. The wallet checks this again before you sign.</p>
        </section>
      )}
      {err && <Callout kind="danger" role="alert"><p>{err}</p></Callout>}
    </Dialog>
  );
}

function Detail({ card, mine, onClose, onSell }: { card: InscriptionCard; mine: boolean; onClose: () => void; onSell: (id: string) => void }) {
  const { settings } = useApp();
  const d = useLoad(() => (card.local ? Promise.resolve(null) : api.ordInscription(card.id)), [card.id]);
  const t = useLoad(() => (card.local ? Promise.resolve([]) : api.ordTransfers(card.id)), [card.id]);
  const sealed = card.contentType === SEALED_CONTENT_TYPE;
  const [sending, setSending] = useState(false);
  const link = `${settings?.ordinals.server_url ?? 'https://ordpool.globalboost.ai'}/inscription/${card.id}`;
  if (sending) return <SendInscription card={card} onClose={onClose} />;
  return (
    <Dialog title={card.local ? 'New inscription' : `Inscription #${card.number.toLocaleString()}`} onClose={onClose} wide footer={
      <>
        <CopyButton text={link} label="Copy link" />
        {mine && <Button variant={sealed ? 'primary' : 'secondary'} icon={<SendIcon aria-hidden="true" />} onClick={() => setSending(true)}>Send</Button>}
      </>
    }>
      {/* First, where it is seen without scrolling. */}
      {mine && !sealed && (
        <div className="btn-row" style={{ marginBottom: '1rem' }}>
          <Button variant="primary" icon={<Tag aria-hidden="true" />} onClick={() => onSell(card.id)}>List for sale</Button>
        </div>
      )}
      {/* Pages get the full width; everything else sits next to its details. */}
      <div className={!sealed && (card.kind === 'html' || card.kind === 'pdf') ? 'stack' : 'grid grid-2'}>
        <div>
          {sealed ? <UnsealPanel id={card.id} /> : (
            <div style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden', background: 'var(--code-bg)', minHeight: 240, display: 'grid', placeItems: 'center' }}>
              <InscriptionContent id={card.id} kind={card.kind} number={card.number} contentLength={card.contentLength} contentType={card.contentType} />
            </div>
          )}
          <p className="small muted" style={{ marginTop: '0.5rem' }}><ShieldCheck size={16} aria-hidden="true" /> Shown in a sealed viewer: content cannot reach the internet or your wallet.</p>
        </div>
        <dl className="kv">
          <dt>Type</dt><dd>{sealed ? 'Private note (encrypted)' : card.contentType} ({formatBytes(card.contentLength)})</dd>
          <dt>Owner</dt><dd>{d.data?.address ?? card.address ? <Chunked value={(d.data?.address ?? card.address)!} /> : '...'}{mine && <> <Pill kind="ok">You</Pill></>}</dd>
          <dt>Boost point</dt><dd className="mono small">{d.data?.location?.satpoint ?? card.location ?? 'lost'}</dd>
          {!card.local && <><dt>Boost</dt><dd>{d.data?.boost != null ? String(d.data.boost) : '...'}{d.data?.satInfo?.rarity ? ` (${String(d.data.satInfo.rarity)})` : ''}</dd></>}
          <dt>Created</dt><dd>{card.genesisTime ? dateTime(card.genesisTime) : '...'}{card.genesisHeight ? `, block ${card.genesisHeight.toLocaleString()}` : ', waiting to be mined'}</dd>
          <dt>Postage</dt><dd>{card.outputValue != null ? formatAmount(card.outputValue, 'BSTY') : ''}</dd>
          {d.data?.metaprotocol && <><dt>Metaprotocol</dt><dd className="mono">{d.data.metaprotocol}</dd></>}
          {(d.data?.parents ?? []).length > 0 && <><dt>Parent</dt><dd>{d.data!.parents.map((p) => <div key={p.id}>{p.number != null ? `#${p.number.toLocaleString()} ` : ''}<span className="mono small">{shortId(p.id, 8)}</span></div>)}</dd></>}
          {(d.data?.children ?? []).length > 0 && <><dt>Children</dt><dd>{d.data!.children.length}: {d.data!.children.slice(0, 6).map((p) => (p.number != null ? `#${p.number.toLocaleString()}` : shortId(p.id, 6))).join(', ')}{d.data!.children.length > 6 ? ', ...' : ''}</dd></>}
          {d.data?.delegate && <><dt>Shows content of</dt><dd className="mono small">{shortId(d.data.delegate, 8)}</dd></>}
          {!card.local && <><dt>Transfers</dt><dd>{d.data?.transferCount ?? '...'}</dd></>}
          <dt>Id</dt><dd className="mono small" style={{ wordBreak: 'break-all' }}>{card.id}</dd>
        </dl>
      </div>
      {card.local && <Callout kind="info"><p>This wallet found this inscription in its own transactions. The Ordinals server will show its number, history and relatives once it has indexed the block.</p></Callout>}
      {!card.local && <h3>History</h3>}
      {card.local ? null : t.data ? (
        <ol>
          {t.data.map((x) => (
            <li key={x.txid + x.kind}>
              <strong>{x.kind === 'genesis' ? 'Inscribed' : 'Transferred'}</strong> {x.time ? dateTime(x.time) : ''} to <span className="mono small">{x.address ? shortId(x.address, 8) : 'unknown'}</span>
            </li>
          ))}
        </ol>
      ) : <div className="skeleton" style={{ height: '3rem' }} />}
      {mine && (
        <Callout kind="info" title="Selling or trading">
          <p>Use <em>List for sale</em> to sign an offer for the Ordpool GlobalBoost marketplace: the buyer pays you and receives the inscription in one transaction. Or share the link and use Send once you have been paid.</p>
        </Callout>
      )}
    </Dialog>
  );
}

function Mempool() {
  const { unit } = useApp();
  const m = useLoad(() => api.ordMempool(), []);
  const [live, setLive] = useState(true);
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => m.reload(), 10_000);
    return () => clearInterval(t);
  }, [live, m.reload]);
  if (m.error) return <Callout kind="caution" title="Could not reach the Ordinals server"><p>{m.error.message}</p></Callout>;
  if (!m.data) return <div className="skeleton" style={{ height: '14rem' }} />;
  const s = m.data.summary;
  return (
    <div className="stack">
      <div className="row">
        <span className="muted">Live from {m.data.server}. Updated {new Date(s.updatedAt).toLocaleTimeString()}.</span>
        <span className="spacer" />
        <label className="check"><input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} /><span>Update every 10 seconds</span></label>
        <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => m.reload()}>Refresh now</Button>
      </div>
      <div className="grid grid-3">
        <div className="card stat"><span className="stat-label">Waiting transactions</span><span className="stat-value">{s.count.toLocaleString()}</span></div>
        <div className="card stat"><span className="stat-label">Next-block fee</span><span className="stat-value">{s.recommended.fastestFee} boost/vB</span></div>
        <div className="card stat"><span className="stat-label">Economy fee</span><span className="stat-value">{s.recommended.economyFee} boost/vB</span></div>
      </div>
      <section aria-labelledby="pb-h">
        <h3 id="pb-h">Next blocks (projected)</h3>
        <div className="blocks">
          {s.projectedBlocks.map((b) => (
            <div key={b.index} className="block projected">
              <div className="small muted">Block +{b.index + 1}</div>
              <div className="block-fee">~{b.medianFee.toFixed(1)} boost/vB</div>
              <div className="small">{b.txCount} transactions</div>
              <div className="small muted">{b.feeRange[0]} to {b.feeRange[b.feeRange.length - 1]} boost/vB</div>
            </div>
          ))}
        </div>
      </section>
      <section aria-labelledby="rt-h">
        <h3 id="rt-h">Latest transactions</h3>
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th scope="col">Transaction</th><th scope="col">Fee rate</th><th scope="col">Size</th><th scope="col">Inscriptions</th><th scope="col" className="amount">Value</th></tr></thead>
            <tbody>
              {m.data.recent.map((t) => (
                <tr key={t.txid}>
                  <td className="mono small">{shortId(t.txid, 10)}</td>
                  <td className="num">{t.feeRate.toFixed(1)} boost/vB</td>
                  <td className="num">{t.vsize} vB</td>
                  <td>{t.inscriptions > 0 ? <Pill kind="info" icon={<Gem aria-hidden="true" />}>{t.inscriptions}</Pill> : <span className="faint">None</span>}</td>
                  <td className="amount">{formatAmount(t.value, unit)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function Ordinals() {
  const { navigate, settings, wallet, toast, refreshWallet, bumpData, inscribeHandoffPending, takeMarketHandoff, marketHandoffPending } = useApp();
  const [tab, setTab] = useState<Tab>('mine');
  // Another screen filled in the Inscribe form (a room invitation, a pinned chat message).
  useEffect(() => {
    if (inscribeHandoffPending) setTab('inscribe');
  }, [inscribeHandoffPending]);
  const [kind, setKind] = useState('');
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<{ c: InscriptionCard; mine: boolean } | null>(null);
  // What the two marketplace tabs start with; `n` makes each start a fresh form.
  const [market, setMarket] = useState<Partial<MarketHandoff> & { n: number }>({ n: 0 });
  const startMarket = (h: MarketHandoff) => {
    setMarket((m) => ({ ...h, n: m.n + 1 }));
    setOpen(null);
    setTab(h.side);
  };
  const sell = (id?: string) => startMarket({ side: 'sell', inscriptionId: id });
  useEffect(() => {
    if (!marketHandoffPending) return;
    const h = takeMarketHandoff();
    if (h) startMarket(h);
  }, [marketHandoffPending, takeMarketHandoff]);
  const mine = useLoad(() => (wallet ? api.ordWalletInscriptions() : Promise.resolve(null)), [wallet?.name]);
  const gallery = useLoad(() => (tab === 'gallery' ? api.ordInscriptions(page, kind || undefined) : Promise.resolve(null)), [tab, page, kind]);

  useEffect(() => {
    if (mine.data?.protected_now) {
      toast('success', `Froze ${mine.data.protected_now} coin(s) holding inscriptions so they are not spent by accident.`);
      refreshWallet();
      bumpData();
    }
  }, [mine.data, toast, refreshWallet, bumpData]);

  if (settings && !settings.ordinals.enabled) {
    return <Empty icon={<Gem size={32} />} title="Ordinals is turned off"><p>Turn it on in Settings to browse inscriptions.</p><Button onClick={() => navigate('settings')}>Settings</Button></Empty>;
  }

  return (
    <>
      <PageHead title="Ordinals" intro="GlobalBoost inscriptions: images, text and more written into individual boosts. Create your own, publicly or as private notes, view them safely, and send them." helpTopic="ordinals" onHelp={(t) => navigate('help', { helpTopic: t })} />
      <Tabs<Tab>
        label="Ordinals sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'mine', label: 'My inscriptions', icon: <Wallet aria-hidden="true" /> },
          { id: 'inscribe', label: 'Inscribe', icon: <PenTool aria-hidden="true" /> },
          { id: 'created', label: 'Created by me', icon: <ListChecks aria-hidden="true" /> },
          { id: 'sell', label: 'List for sale', icon: <Tag aria-hidden="true" /> },
          { id: 'buy', label: 'Buy', icon: <ShoppingCart aria-hidden="true" /> },
          { id: 'gallery', label: 'Gallery', icon: <Images aria-hidden="true" /> },
          { id: 'mempool', label: 'Live mempool', icon: <Activity aria-hidden="true" /> },
        ]}
      />
      {tab === 'mine' && (
        <TabPanel id="mine">
          {!wallet && <Callout kind="info"><p>Open a wallet to see its inscriptions.</p></Callout>}
          {mine.error && <Callout kind="caution" title="Could not check inscriptions"><p>{mine.error.message}</p></Callout>}
          {mine.loading && !mine.data && wallet && <div className="skeleton" style={{ height: '12rem' }} />}
          {mine.data && (
            <>
              {mine.data.server_error && (
                <Callout kind="caution" title="The Ordinals server could not be asked">
                  <p>{mine.data.server_error} Inscriptions this wallet found in its own transactions are still listed and protected; inscriptions sent to you later appear once the server can be reached.</p>
                </Callout>
              )}
              <div className="row" style={{ marginBottom: '1rem' }}>
                <span className="muted">{mine.data.server_error ? '' : `Checked ${mine.data.addresses_checked} addresses with coins. `}{mine.data.found_locally ? `${mine.data.found_locally} found by the wallet itself. ` : ''}{settings?.ordinals.protect_inscriptions ? 'Coins holding inscriptions are frozen automatically.' : ''}</span>
                <span className="spacer" />
                <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => mine.reload()}>Check again</Button>
                {mine.data.inscriptions.some(canSell) && <Button size="sm" variant="primary" icon={<Tag aria-hidden="true" />} onClick={() => sell()}>List for sale</Button>}
              </div>
              {mine.data.inscriptions.length === 0 ? (
                <Empty icon={<Gem size={32} />} title="No inscriptions in this wallet">Create one on the Inscribe tab, or receive inscriptions on a Taproot (gb1p) address from the Receive screen.</Empty>
              ) : (
                <div className="gallery">{mine.data.inscriptions.map((c) => <Card key={c.id} c={c} onOpen={(x) => setOpen({ c: x, mine: true })} onSell={sell} />)}</div>
              )}
            </>
          )}
        </TabPanel>
      )}
      {tab === 'gallery' && (
        <TabPanel id="gallery">
          <div className="row" style={{ marginBottom: '1rem' }}>
            <Segmented
              label="Content type"
              value={kind}
              onChange={(k) => { setKind(k); setPage(0); }}
              options={[{ id: '', label: 'All' }, { id: 'image', label: 'Images' }, { id: 'svg', label: 'SVG' }, { id: 'text', label: 'Text' }, { id: 'html', label: 'HTML' }, { id: 'pdf', label: 'PDF' }, { id: 'json', label: 'JSON' }]}
            />
            <span className="spacer" />
            {wallet && <Button size="sm" icon={<Tag aria-hidden="true" />} onClick={() => sell()}>List one of mine for sale</Button>}
          </div>
          {gallery.error && <Callout kind="caution" title="Could not reach the Ordinals server"><p>{gallery.error.message}</p></Callout>}
          {gallery.data && (
            <>
              <p className="muted">{gallery.data.total.toLocaleString()} inscriptions, newest first.</p>
              <div className="gallery">{gallery.data.inscriptions.map((c) => {
                const own = (mine.data?.inscriptions ?? []).some((m) => m.id === c.id);
                return <Card key={c.id} c={c} onOpen={(x) => setOpen({ c: x, mine: own })} onSell={own ? sell : undefined} />;
              })}</div>
              <div className="btn-row" style={{ marginTop: '1rem' }}>
                <Button disabled={page === 0} onClick={() => setPage(page - 1)}>Newer</Button>
                <span>Page {page + 1}</span>
                <Button disabled={(page + 1) * gallery.data.limit >= gallery.data.total} onClick={() => setPage(page + 1)}>Older</Button>
              </div>
            </>
          )}
        </TabPanel>
      )}
      {tab === 'inscribe' && (
        <TabPanel id="inscribe">
          {!wallet ? <Callout kind="info"><p>Open a wallet to inscribe.</p></Callout> : <InscribeTab mine={mine.data?.inscriptions ?? []} onDone={() => { mine.reload(); setTab('created'); }} />}
        </TabPanel>
      )}
      {tab === 'created' && (
        <TabPanel id="created">
          {!wallet ? <Callout kind="info"><p>Open a wallet to see what it created.</p></Callout> : <CreatedTab />}
        </TabPanel>
      )}
      {tab === 'sell' && (
        <TabPanel id="sell">
          {!wallet ? <Callout kind="info"><p>Open the wallet that holds the inscription.</p></Callout> : <SellTab key={market.n} inscriptionId={market.side === 'sell' ? market.inscriptionId : undefined} text={market.side === 'sell' ? market.text : undefined} mine={mine.data?.inscriptions ?? []} />}
        </TabPanel>
      )}
      {tab === 'buy' && (
        <TabPanel id="buy">
          {!wallet ? <Callout kind="info"><p>Open the wallet you want to pay from.</p></Callout> : <BuyTab key={market.n} text={market.side === 'buy' ? market.text : undefined} />}
        </TabPanel>
      )}
      {tab === 'mempool' && <TabPanel id="mempool"><Mempool /></TabPanel>}
      {open && <Detail card={open.c} mine={open.mine} onClose={() => setOpen(null)} onSell={sell} />}
      <p className="small muted" style={{ marginTop: '1.5rem' }}><Share2 size={14} aria-hidden="true" /> Data from {settings?.ordinals.server_url}{settings?.tor.mode !== 'off' ? ' over Tor' : ''}. Run your own Ordpool GlobalBoost for full privacy.</p>
    </>
  );
}
