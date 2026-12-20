import { useEffect, useState } from 'react';
import { Bot, Eye, Gem, Network as NetIcon, Plug, Save, ShieldCheck, Stethoscope, Video } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api } from '../../lib/api';
import { useLoad } from '../../lib/useLoad';
import type { Settings } from '../../lib/types';
import { Button, Callout, Field, PageHead, Pill, Progress, Segmented, TabPanel, Tabs } from '../../ui';

type Tab = 'connection' | 'privacy' | 'appearance' | 'ordinals' | 'ai' | 'boostr' | 'diagnostics';

export function SettingsView() {
  const { settings, saveSettings, toast, navigate, setTor, tor, refreshNode, refreshWallet, info, setAppearance, reconnect } = useApp();
  const [tab, setTab] = useState<Tab>('connection');
  const [draft, setDraft] = useState<Settings | null>(settings);
  const [busy, setBusy] = useState<string | null>(null);
  // Result of "Save and check this server" on the Video rooms tab.
  const [serverCheck, setServerCheck] = useState<{ ok: boolean; message: string } | null>(null);
  const probe = useLoad(() => api.detectLocalNode(), [settings?.node.network, settings?.node.datadir]);
  const log = useLoad(() => (tab === 'diagnostics' ? api.logTail(200) : Promise.resolve('')), [tab]);
  useEffect(() => setDraft(settings), [settings]);
  if (!draft) return null;

  const checkRoomServer = async () => {
    setBusy('rooms');
    setServerCheck(null);
    try {
      await saveSettings(draft);
      const info = await api.roomsCheckServer();
      setServerCheck({ ok: true, message: `It says: no recording, no capture, no analytics${info.lobby_default ? ', lobby on for new rooms' : ''} (room software ${info.upstream_version || 'unknown'}). Rooms on it can open inside the wallet.` });
    } catch (e) {
      setServerCheck({ ok: false, message: (e as { message: string }).message });
    } finally {
      setBusy(null);
    }
  };

  const set = <K extends keyof Settings>(k: K, patch: Partial<Settings[K]>) => setDraft({ ...draft, [k]: { ...(draft[k] as object), ...patch } } as Settings);

  const save = async (msg = 'Settings saved.') => {
    setBusy('save');
    try {
      await saveSettings(draft);
      toast('success', msg);
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(null);
    }
  };

  const connect = async () => {
    setBusy('connect');
    try {
      await saveSettings(draft);
      const st = await reconnect();
      if (st.starting) toast('info', `The built-in node is starting: ${st.starting}. The wallet connects as soon as it is ready.`);
      else toast(st.connected ? 'success' : 'error', st.connected ? `Connected to ${st.version || 'GlobalBoost Core'} at block ${st.blocks.toLocaleString()}.` : st.error?.message ?? 'Could not connect.');
      refreshNode();
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(null);
    }
  };

  const applyTor = async () => {
    setBusy('tor');
    try {
      await saveSettings(draft);
      const t = await api.torApply();
      setTor(t);
      toast(t.state === 'error' ? 'error' : 'success', t.state === 'error' ? t.message ?? 'Tor problem' : draft.tor.mode === 'off' ? 'Tor turned off.' : 'Tor is starting. Connections wait for it.');
      // The built-in node picks up the new setting when it restarts.
      const reconnectNode = draft.node.backend === 'bundled_node' ? api.restartBundledNode().then(() => reconnect()) : reconnect();
      reconnectNode.then(() => { refreshNode(); refreshWallet(); }).catch(() => refreshNode());
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(null);
    }
  };

  const remoteHttp = draft.node.backend === 'remote_node' && /^http:\/\//i.test(draft.node.url) && !/\.onion(:|\/|$)/i.test(draft.node.url) && draft.tor.mode === 'off';

  return (
    <>
      <PageHead title="Settings" intro="Changes to the connection and Tor take effect when you select the button at the bottom of each section." />
      <Tabs<Tab>
        label="Settings sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'connection', label: 'Connection', icon: <Plug aria-hidden="true" /> },
          { id: 'privacy', label: 'Privacy and Tor', icon: <ShieldCheck aria-hidden="true" /> },
          { id: 'appearance', label: 'Appearance and reading', icon: <Eye aria-hidden="true" /> },
          { id: 'ordinals', label: 'Ordinals', icon: <Gem aria-hidden="true" /> },
          { id: 'ai', label: 'AI Studio', icon: <Bot aria-hidden="true" /> },
          { id: 'boostr', label: 'Video rooms', icon: <Video aria-hidden="true" /> },
          { id: 'diagnostics', label: 'Diagnostics', icon: <Stethoscope aria-hidden="true" /> },
        ]}
      />

      {tab === 'connection' && (
        <TabPanel id="connection">
          <section className="card stack">
            <div role="radiogroup" aria-label="Where is your GlobalBoost node?" className="choice-grid">
              {([
                ['bundled_node', 'Built-in node (recommended)', info?.node_bundled === false ? 'Not included in this copy of the wallet.' : 'Included with the wallet. It starts and stops with the wallet; nothing else to install.'],
                ['local_node', 'GlobalBoost Core on this computer', 'The GlobalBoost-Y app (globalboost-qt or globalboostd) you run yourself.'],
                ['remote_node', 'My node elsewhere', 'Your own node at home or on a server, ideally reached over Tor (.onion).'],
              ] as const).map(([id, title, desc]) => (
                <button key={id} type="button" role="radio" aria-checked={draft.node.backend === id} className="choice" onClick={() => set('node', { backend: id })}>
                  <strong>{title}</strong><span>{desc}</span>
                </button>
              ))}
            </div>
            <div className="grid grid-2">
              <Field label="Network" htmlFor="net" hint="Use mainnet for real BSTY. Testnet and regtest are for testing.">
                <select id="net" className="select" value={draft.node.network} onChange={(e) => set('node', { network: e.target.value as Settings['node']['network'] })}>
                  <option value="mainnet">Mainnet (real BSTY)</option><option value="testnet">Testnet</option><option value="signet">Signet</option><option value="regtest">Regtest</option>
                </select>
              </Field>
              {draft.node.backend === 'bundled_node' && (
                <Field label="Disk space for old blocks" htmlFor="prune" hint="The node checks every block either way. Keeping every block is needed to restore an old wallet backup with its history.">
                  <select id="prune" className="select" value={draft.node.prune_mib} onChange={(e) => set('node', { prune_mib: Number(e.target.value) })}>
                    <option value={2048}>About 2 GB (recommended)</option><option value={5120}>About 5 GB</option><option value={0}>Keep every block</option>
                    {![0, 2048, 5120].includes(draft.node.prune_mib) && <option value={draft.node.prune_mib}>About {(draft.node.prune_mib / 1024).toFixed(1)} GB</option>}
                  </select>
                </Field>
              )}
            </div>
            {draft.node.backend === 'local_node' && (
              <>
                <Field label="GlobalBoost data folder" htmlFor="dd" hint={`Leave empty for the usual place${probe.data?.datadir ? ` (${probe.data.datadir})` : ''}.`}>
                  <input id="dd" className="input mono" value={draft.node.datadir} onChange={(e) => set('node', { datadir: e.target.value })} placeholder={probe.data?.datadir ?? ''} />
                </Field>
                {probe.data && (
                  <div className="row">
                    <Pill kind={probe.data.datadir_exists ? 'ok' : 'warn'}>{probe.data.datadir_exists ? 'Data folder found' : 'Data folder not found'}</Pill>
                    <Pill kind={probe.data.cookie_found ? 'ok' : 'warn'} tip="GlobalBoost Core writes this login file while it runs with server=1">{probe.data.cookie_found ? 'Node is running (cookie found)' : 'Node not running (no cookie)'}</Pill>
                    <Pill kind={probe.data.conf_found ? 'ok' : undefined}>{probe.data.conf_found ? 'globalboost.conf found' : 'No globalboost.conf'}</Pill>
                  </div>
                )}
                <details>
                  <summary>Use a user name and password instead of the cookie</summary>
                  <div className="grid grid-2" style={{ marginTop: '0.75rem' }}>
                    <Field label="RPC user" htmlFor="ru"><input id="ru" className="input" value={draft.node.rpc_user} onChange={(e) => set('node', { rpc_user: e.target.value })} /></Field>
                    <Field label="RPC password" htmlFor="rp"><input id="rp" type="password" className="input" value={draft.node.rpc_password} onChange={(e) => set('node', { rpc_password: e.target.value })} /></Field>
                  </div>
                </details>
              </>
            )}
            {draft.node.backend === 'remote_node' && (
              <>
                <Field label="Node address" htmlFor="url" hint="For example http://192.168.1.10:8225 or http://abc...xyz.onion:8225">
                  <input id="url" className="input mono" value={draft.node.url} onChange={(e) => set('node', { url: e.target.value })} />
                </Field>
                <div className="grid grid-2">
                  <Field label="RPC user" htmlFor="ru2" help="Create a limited user on the node with rpcauth and rpcwhitelist."><input id="ru2" className="input" value={draft.node.rpc_user} onChange={(e) => set('node', { rpc_user: e.target.value })} /></Field>
                  <Field label="RPC password" htmlFor="rp2"><input id="rp2" type="password" className="input" value={draft.node.rpc_password} onChange={(e) => set('node', { rpc_password: e.target.value })} /></Field>
                </div>
                {remoteHttp && <Callout kind="caution" title="This connection is not encrypted"><p>Over plain http, your password and wallet data cross the network readable. Use the node's .onion address with Tor, or a VPN or SSH tunnel.</p></Callout>}
              </>
            )}
            <div className="btn-row">
              <Button variant="primary" size="lg" icon={<Plug aria-hidden="true" />} busy={busy === 'connect'} onClick={connect}>Save and connect</Button>
              {draft.node.backend === 'bundled_node' && <Button onClick={() => navigate('node')}>Open Node</Button>}
              <Button variant="ghost" onClick={() => navigate('help', { helpTopic: 'connect-node' })}>How to set up a node</Button>
            </div>
          </section>
        </TabPanel>
      )}

      {tab === 'privacy' && (
        <TabPanel id="privacy">
          <section className="card stack">
            <h2>Tor</h2>
            <p className="muted">Tor hides your IP address from remote nodes, the Ordinals server and anyone watching your network. When Tor is on, the wallet never falls back to a direct connection.</p>
            <div role="radiogroup" aria-label="Tor mode" className="choice-grid">
              {([
                ['builtin', 'Built-in Tor', info?.tor_embedded ? 'Runs inside the wallet. Nothing to install. Recommended.' : 'Not included in this build.'],
                ['external', 'Tor I already run', 'Tor Browser (port 9150) or the tor service (port 9050).'],
                ['off', 'Off', 'Direct connections. Your IP address is visible to remote servers.'],
              ] as const).map(([id, title, desc]) => (
                <button key={id} type="button" role="radio" aria-checked={draft.tor.mode === id} className="choice" disabled={id === 'builtin' && !info?.tor_embedded} onClick={() => set('tor', { mode: id })}>
                  <strong>{title}</strong><span>{desc}</span>
                </button>
              ))}
            </div>
            {draft.tor.mode === 'external' && (
              <Field label="Tor proxy address" htmlFor="tp" hint="host:port, for example 127.0.0.1:9150"><input id="tp" className="input mono" value={draft.tor.external_proxy} onChange={(e) => set('tor', { external_proxy: e.target.value })} /></Field>
            )}
            {tor && tor.mode !== 'off' && (
              <div className="stack">
                <div className="row"><strong>Status:</strong> {tor.state === 'ready' ? <Pill kind="ok">Connected to Tor</Pill> : tor.state === 'error' ? <Pill kind="bad">Problem</Pill> : <Pill kind="info">Starting</Pill>}</div>
                {tor.state === 'starting' && <Progress value={tor.progress ?? 0} label="Tor start-up progress" />}
                {tor.message && <p className="small muted">{tor.message}</p>}
              </div>
            )}
            <Callout kind="info" title="Your node's own connections">
              <p>A node on this computer makes its own peer connections. To route those through Tor too, add <code>proxy=127.0.0.1:9050</code> (or the built-in port) and <code>listen=0</code> to globalboost.conf. The built-in node does this automatically.</p>
            </Callout>
            <div className="btn-row"><Button variant="primary" size="lg" icon={<ShieldCheck aria-hidden="true" />} busy={busy === 'tor'} onClick={applyTor}>Save and apply</Button><Button variant="ghost" onClick={() => navigate('help', { helpTopic: 'tor' })}>About Tor</Button></div>
          </section>
          <section className="card stack" style={{ marginTop: '1.25rem' }} aria-labelledby="tx-privacy">
            <h2 id="tx-privacy">Sending privately</h2>
            <label className="check"><input type="checkbox" checked={draft.privacy.broadcast_tor_only} onChange={(e) => set('privacy', { broadcast_tor_only: e.target.checked })} /><span><strong>Only broadcast over Tor</strong><br /><span className="muted">Refuse to send any transaction unless the node reaches its peers only through Tor, so nobody can link your payments to your IP address. The transaction editor can also turn this on for a single sensitive transaction.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.privacy.payjoin} onChange={(e) => set('privacy', { payjoin: e.target.checked })} /><span><strong>Use PayJoin when the receiver offers it</strong> (recommended)<br /><span className="muted">When a payment request includes a PayJoin address, the receiver adds one of their own coins to your payment. Outsiders can then no longer assume every input belongs to you. Your wallet checks the receiver's changes before it signs.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.privacy.payjoin_fallback} disabled={!draft.privacy.payjoin} onChange={(e) => set('privacy', { payjoin_fallback: e.target.checked })} /><span><strong>If PayJoin fails, send the payment normally</strong><br /><span className="muted">The receiver can broadcast your ordinary payment anyway, so this is the usual choice. Turn it off to be asked instead.</span></span></label>
            <div><Button variant="primary" icon={<Save aria-hidden="true" />} busy={busy === 'save'} onClick={() => save()}>Save</Button></div>
          </section>
        </TabPanel>
      )}

      {tab === 'appearance' && (
        <TabPanel id="appearance">
          <section className="card stack">
            <div className="field"><span className="label">Colour theme</span>
              <Segmented label="Colour theme" value={draft.appearance.theme} onChange={(theme) => { set('appearance', { theme }); setAppearance({ theme }); }} options={[{ id: 'dark', label: 'Dark (easier on the eyes at night)' }, { id: 'light', label: 'Light' }]} />
            </div>
            <Field label={`Text size: ${Math.round(draft.appearance.font_scale * 100)}%`} htmlFor="fs" hint="Also with Ctrl and + or Ctrl and minus, anywhere in the app.">
              <input id="fs" type="range" min={0.9} max={2} step={0.05} value={draft.appearance.font_scale} onChange={(e) => { const font_scale = Number(e.target.value); set('appearance', { font_scale }); setAppearance({ font_scale }); }} style={{ width: '100%', minHeight: '2rem' }} />
            </Field>
            <Field label={`Interface zoom: ${Math.round(draft.appearance.ui_scale * 100)}%`} htmlFor="uz" hint="Makes everything bigger, including buttons and icons.">
              <input id="uz" type="range" min={1} max={1.75} step={0.05} value={draft.appearance.ui_scale} onChange={(e) => { const ui_scale = Number(e.target.value); set('appearance', { ui_scale }); setAppearance({ ui_scale }); }} style={{ width: '100%', minHeight: '2rem' }} />
            </Field>
            <label className="check"><input type="checkbox" checked={draft.appearance.high_contrast} onChange={(e) => { set('appearance', { high_contrast: e.target.checked }); setAppearance({ high_contrast: e.target.checked }); }} /><span><strong>Maximum contrast</strong><br /><span className="muted">Pure black and white with stronger outlines.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.appearance.reduce_motion} onChange={(e) => { set('appearance', { reduce_motion: e.target.checked }); setAppearance({ reduce_motion: e.target.checked }); }} /><span><strong>Reduce motion</strong><br /><span className="muted">Turns off animations.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.appearance.advanced_mode} onChange={(e) => set('appearance', { advanced_mode: e.target.checked })} /><span><strong>Show advanced details</strong><br /><span className="muted">Raw PSBTs, descriptors and script types.</span></span></label>
            <div className="field"><span className="label">Show amounts in</span>
              <Segmented label="Amount unit" value={draft.appearance.unit} onChange={(unit) => set('appearance', { unit })} options={[{ id: 'BSTY', label: 'BSTY' }, { id: 'boosts', label: 'boosts (1 BSTY = 100,000,000 boosts)' }]} />
            </div>
            <div className="card" style={{ background: 'var(--surface-2)' }} aria-label="Preview">
              <strong>Preview:</strong> The quick brown fox jumps over the lazy dog. Address <span className="mono">YEtt Xw73 ax47 DKex</span>. 0123456789 Il1 O0
            </div>
            <div><Button variant="primary" icon={<Save aria-hidden="true" />} busy={busy === 'save'} onClick={() => save()}>Save</Button></div>
          </section>
        </TabPanel>
      )}

      {tab === 'ordinals' && (
        <TabPanel id="ordinals">
          <section className="card stack">
            <label className="check"><input type="checkbox" checked={draft.ordinals.enabled} onChange={(e) => set('ordinals', { enabled: e.target.checked })} /><span><strong>Turn on Ordinals features</strong></span></label>
            <Field label="Ordpool server" htmlFor="ordurl" hint="https://ordpool.globalboost.ai, or your own Ordpool GlobalBoost for full privacy.">
              <input id="ordurl" className="input mono" value={draft.ordinals.server_url} onChange={(e) => set('ordinals', { server_url: e.target.value })} />
            </Field>
            {!/localhost|127\.0\.0\.1|\.onion/.test(draft.ordinals.server_url) && (
              <Callout kind="caution" title="Privacy">
                <p>To find your inscriptions, the wallet asks this server about your addresses. The server could link them together. Turn on Tor to hide your IP address, or run your own Ordpool.</p>
              </Callout>
            )}
            <label className="check"><input type="checkbox" checked={draft.ordinals.protect_inscriptions} onChange={(e) => set('ordinals', { protect_inscriptions: e.target.checked })} /><span><strong>Protect inscriptions</strong> (recommended)<br /><span className="muted">Coins holding inscriptions are frozen so ordinary payments never spend them.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.ordinals.broadcast_tor_only} onChange={(e) => set('ordinals', { broadcast_tor_only: e.target.checked })} /><span><strong>Only broadcast inscriptions over Tor</strong><br /><span className="muted">Refuse to send commit and reveal transactions unless the node reaches its peers only through Tor, so nobody can link your inscriptions to your IP address. With the built-in node, turn on Tor on the Privacy tab.</span></span></label>
            <Field label="Default postage" htmlFor="ordpostage" hint="Boosts that travel with each new inscription (at least 546). 10,000 is the usual amount.">
              <div className="input-group" style={{ maxWidth: '14rem' }}><input id="ordpostage" className="input num" inputMode="numeric" value={String(draft.ordinals.default_postage)} onChange={(e) => set('ordinals', { default_postage: Math.max(0, Math.floor(Number(e.target.value) || 0)) })} /><span className="input-suffix">boosts</span></div>
            </Field>
            <div><Button variant="primary" icon={<Save aria-hidden="true" />} busy={busy === 'save'} onClick={() => save()}>Save</Button></div>
          </section>
        </TabPanel>
      )}

      {tab === 'ai' && (
        <TabPanel id="ai">
          <section className="card stack">
            <div className="field"><span className="label">Which model servers may the AI Studio use?</span>
              <Segmented label="Allowed model servers" value={draft.ai.scope} onChange={(scope) => set('ai', { scope })} options={[{ id: 'this_computer', label: 'This computer only' }, { id: 'local_network', label: 'Also my local network' }]} />
            </div>
            <Field label="Preferred model" htmlFor="defmodel" hint="Used first when found, for example globalboost-1 or llama3.2."><input id="defmodel" className="input mono" value={draft.ai.default_model} onChange={(e) => set('ai', { default_model: e.target.value })} /></Field>
            <label className="check"><input type="checkbox" checked={draft.ai.web_search} onChange={(e) => set('ai', { web_search: e.target.checked })} /><span><strong>Allow web search</strong><br /><span className="muted">Search words are sent to the search service below (through Tor when on). Off by default.</span></span></label>
            {draft.ai.web_search && (
              <Field label="SearxNG address" htmlFor="sx" hint="Your own or a trusted SearxNG instance with JSON output enabled."><input id="sx" className="input mono" value={draft.ai.searxng_url} onChange={(e) => set('ai', { searxng_url: e.target.value })} /></Field>
            )}
            <div><Button variant="primary" icon={<Save aria-hidden="true" />} busy={busy === 'save'} onClick={() => save()}>Save</Button></div>
          </section>
        </TabPanel>
      )}

      {tab === 'boostr' && (
        <TabPanel id="boostr">
          <section className="card stack">
            <p className="muted" style={{ margin: 0 }}>Video rooms let you call other GlobalBoost users. Private rooms open in their own wallet window with no recording; any room can also open in your web browser. The wallet does not need to be unlocked.</p>
            <label className="check"><input type="checkbox" checked={draft.boostr.enabled} onChange={(e) => set('boostr', { enabled: e.target.checked })} /><span><strong>Show Boostr video rooms</strong><br /><span className="muted">The Meet on Boostr screen and the Meet buttons next to addresses on Receive, Send and History.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.boostr.confirm_before_open} disabled={!draft.boostr.enabled} onChange={(e) => set('boostr', { confirm_before_open: e.target.checked })} /><span><strong>Explain and ask before opening a room</strong> (recommended)<br /><span className="muted">Shows the room link, what the room server and the other people can see, and where the room opens.</span></span></label>
            <label className="check"><input type="checkbox" checked={draft.boostr.in_app} disabled={!draft.boostr.enabled} onChange={(e) => set('boostr', { in_app: e.target.checked })} /><span><strong>Open rooms inside the wallet</strong> (recommended)<br /><span className="muted">In their own window, kept apart from your wallet, with no recording, and through Tor when Tor is on. When this is off, or where this computer cannot do it, rooms open in your web browser.</span></span></label>
          </section>

          <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="rooms-you-h">
            <h2 id="rooms-you-h">In the room</h2>
            <Field label="Name shown to the others" htmlFor="rooms-name" hint="Anything you like. Leave it empty to appear as Guest.">
              <input id="rooms-name" className="input" maxLength={64} value={draft.boostr.display_name} autoComplete="off" onChange={(e) => set('boostr', { display_name: e.target.value })} />
            </Field>
            <label className="check"><input type="checkbox" checked={draft.boostr.camera_on} onChange={(e) => set('boostr', { camera_on: e.target.checked })} /><span><strong>Join with the camera on</strong></span></label>
            <label className="check"><input type="checkbox" checked={draft.boostr.microphone_on} onChange={(e) => set('boostr', { microphone_on: e.target.checked })} /><span><strong>Join with the microphone on</strong></span></label>
          </section>

          <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="rooms-server-h">
            <h2 id="rooms-server-h">Room server</h2>
            <p className="muted" style={{ margin: 0 }}>The room server introduces the people in a room to each other and keeps the lobby and the room password. Sound and picture do not go through it. It sees the room name, the names people show and the address they connect from (a Tor address when Tor is on). Anyone can run one: the guide explains how.</p>
            <Field label="Room server address" htmlFor="rooms-server" hint="For example https://boostr.globalboost.ai. Only https addresses, a server on this computer, or a .onion address.">
              <input id="rooms-server" className="input mono" value={draft.boostr.server_url} autoComplete="off" spellCheck={false} onChange={(e) => { setServerCheck(null); set('boostr', { server_url: e.target.value }); }} />
            </Field>
            <div className="btn-row">
              <Button icon={<ShieldCheck aria-hidden="true" />} busy={busy === 'rooms'} onClick={checkRoomServer} tip="Saves these settings, then asks the server whether it is the private-rooms build without recording">Save and check this server</Button>
            </div>
            {serverCheck && (
              <Callout kind={serverCheck.ok ? 'success' : 'caution'} role="status" title={serverCheck.ok ? 'This is a private-rooms server' : 'Rooms on this server open in your web browser'}>
                <p>{serverCheck.message}</p>
              </Callout>
            )}
          </section>

          <section className="card stack" style={{ marginTop: '1.5rem' }} aria-labelledby="rooms-tor-h">
            <h2 id="rooms-tor-h">Calls while Tor is on</h2>
            <p className="muted" style={{ margin: 0 }}>The connection to the room server always goes through Tor while Tor is on. Sound and picture cannot: Tor does not carry that kind of traffic. Choose what they do instead.</p>
            <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0, gap: '0.75rem' }}>
              <legend className="sr-only">Calls while Tor is on</legend>
              <label className="check"><input type="radio" name="rooms-tor-media" checked={draft.boostr.tor_media === 'relay'} onChange={() => set('boostr', { tor_media: 'relay' })} /><span><strong>Relays only</strong> (recommended)<br /><span className="muted">The call goes through a relay, so the other people never see your IP address. Slower, and the room server must offer a relay, or nobody can be connected.</span></span></label>
              <label className="check"><input type="radio" name="rooms-tor-media" checked={draft.boostr.tor_media === 'direct'} onChange={() => set('boostr', { tor_media: 'direct' })} /><span><strong>Direct calls</strong><br /><span className="muted">Faster and works everywhere. The people in the room can see your IP address, even though Tor is on.</span></span></label>
            </fieldset>
            <div><Button variant="primary" icon={<Save aria-hidden="true" />} busy={busy === 'save'} onClick={() => save()}>Save</Button></div>
          </section>
        </TabPanel>
      )}

      {tab === 'diagnostics' && (
        <TabPanel id="diagnostics">
          <section className="card stack">
            <dl className="kv">
              <dt>Version</dt><dd>GlobalBoost Wallet {info?.version}</dd>
              <dt>Platform</dt><dd>{info?.platform}, {info?.cpus} CPU threads</dd>
              <dt>Built-in Tor</dt><dd>{info?.tor_embedded ? 'Included' : 'Not included'}</dd>
              <dt>Bundled tools</dt><dd>bsty-miner {info?.miner_bundled ? 'found' : 'not found'}, globalboostd {info?.node_bundled ? 'found' : 'not found'}</dd>
            </dl>
            <h3><NetIcon aria-hidden="true" style={{ verticalAlign: '-4px', marginRight: 8 }} />Recent log</h3>
            <pre className="log">{log.data || 'No log yet.'}</pre>
            <p className="small muted">The log never contains passwords or private keys. Share it when asking for help.</p>
          </section>
        </TabPanel>
      )}
    </>
  );
}
