// Private AI Studio panel. Talks only to model servers on this computer through the
// backend relay (crates/bsty-ai). The full GlobalBoost Studio opens in its own
// sandboxed window.
import { useEffect, useRef, useState } from 'react';
import { Bot, Columns2, ExternalLink, Lock, MessageSquare, RefreshCw, Search, Send as SendIcon, Square, Trash2 } from 'lucide-react';
import { useApp } from '../../lib/appstate';
import { api, on } from '../../lib/api';
import { useLoad } from '../../lib/useLoad';
import type { AiEndpoint, ChatMessage } from '../../lib/types';
import { Button, Callout, Field, PageHead, Pill, TabPanel, Tabs } from '../../ui';

type Tab = 'chat' | 'compare';
const newId = () => Math.random().toString(36).slice(2);

const DEFAULT_SYSTEM = 'You are a helpful, plain-spoken assistant. Keep answers short and accurate. Never give price predictions or buy/sell advice.';

async function stream(jobId: string, base: string, model: string, messages: ChatMessage[], onDelta: (d: string) => void) {
  const unlisten = await on<{ job_id: string; delta: string }>('ai-delta', (e) => {
    if (e.job_id === jobId) onDelta(e.delta);
  });
  try {
    return await api.aiChat(jobId, base, model, messages, { temperature: 0.7 });
  } finally {
    unlisten();
  }
}

function ModelPicker({ endpoints, base, setBase, model, setModel, idSuffix }: { endpoints: AiEndpoint[]; base: string; setBase: (s: string) => void; model: string; setModel: (s: string) => void; idSuffix: string }) {
  const ep = endpoints.find((e) => e.base_url === base) ?? endpoints[0];
  return (
    <div className="grid grid-2">
      <Field label="Model server" htmlFor={`srv-${idSuffix}`}>
        <select id={`srv-${idSuffix}`} className="select" value={ep?.base_url ?? ''} onChange={(e) => setBase(e.target.value)}>
          {endpoints.map((e) => <option key={e.base_url} value={e.base_url}>{e.name} ({e.base_url})</option>)}
        </select>
      </Field>
      <Field label="Model" htmlFor={`mdl-${idSuffix}`}>
        <select id={`mdl-${idSuffix}`} className="select" value={model} onChange={(e) => setModel(e.target.value)}>
          {(ep?.models ?? []).map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </Field>
    </div>
  );
}

function Chat({ endpoints }: { endpoints: AiEndpoint[] }) {
  const { settings, toast } = useApp();
  const [base, setBase] = useState(endpoints[0]?.base_url ?? '');
  const [model, setModel] = useState(settings?.ai.default_model && endpoints[0]?.models.includes(settings.ai.default_model) ? settings.ai.default_model : endpoints[0]?.models[0] ?? '');
  const [system, setSystem] = useState(DEFAULT_SYSTEM);
  const [msgs, setMsgs] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [job, setJob] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.scrollTo({ top: list.current.scrollHeight }); }, [msgs]);

  const send = async () => {
    const text = input.trim();
    if (!text || !model) return;
    const history: ChatMessage[] = [...msgs, { role: 'user', content: text }];
    setMsgs([...history, { role: 'assistant', content: '' }]);
    setInput('');
    const id = newId();
    setJob(id);
    try {
      await stream(id, base, model, [{ role: 'system', content: system }, ...history], (d) =>
        setMsgs((m) => { const c = [...m]; c[c.length - 1] = { role: 'assistant', content: c[c.length - 1].content + d }; return c; }));
    } catch (e) {
      toast('error', (e as { message: string }).message);
      setMsgs((m) => m.slice(0, -1));
    } finally {
      setJob(null);
    }
  };

  return (
    <div className="stack">
      <ModelPicker endpoints={endpoints} base={base} setBase={setBase} model={model} setModel={setModel} idSuffix="chat" />
      <details>
        <summary>Instructions for the model</summary>
        <Field label="System instructions" htmlFor="sys"><textarea id="sys" className="textarea" value={system} onChange={(e) => setSystem(e.target.value)} /></Field>
      </details>
      <div className="card" style={{ padding: '1rem' }}>
        <div className="chat" ref={list} role="log" aria-live="polite" aria-label="Conversation">
          {msgs.length === 0 && <p className="muted">Ask anything. Your messages go only to {base || 'your local model'}.</p>}
          {msgs.map((m, i) => (
            <div key={i} className={`msg ${m.role}`}>
              <div className="msg-role">{m.role === 'user' ? 'You' : model}</div>
              {m.content || <span className="spinner" aria-label="Thinking" />}
            </div>
          ))}
        </div>
      </div>
      <form className="stack" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <Field label="Your message" htmlFor="chat-in" hint="Enter sends. Shift+Enter starts a new line.">
          <textarea id="chat-in" className="textarea" value={input} onChange={(e) => setInput(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
        </Field>
        <div className="btn-row">
          {job ? <Button variant="danger" icon={<Square aria-hidden="true" />} onClick={() => api.aiCancel(job)}>Stop</Button> : <Button variant="primary" type="submit" icon={<SendIcon aria-hidden="true" />} disabled={!input.trim() || !model}>Send</Button>}
          <Button variant="ghost" icon={<Trash2 aria-hidden="true" />} disabled={!msgs.length || !!job} onClick={() => setMsgs([])}>New chat</Button>
        </div>
      </form>
    </div>
  );
}

function Compare({ endpoints }: { endpoints: AiEndpoint[] }) {
  const { toast } = useApp();
  const all = endpoints.flatMap((e) => e.models.map((m) => ({ base: e.base_url, model: m, label: `${m} (${e.name})` })));
  const [a, setA] = useState(0);
  const [b, setB] = useState(Math.min(1, all.length - 1));
  const [prompt, setPrompt] = useState('');
  const [out, setOut] = useState<[string, string]>(['', '']);
  const [busy, setBusy] = useState(false);
  const [revealed, setRevealed] = useState(false);
  const [swap] = useState(() => Math.random() < 0.5);

  const run = async () => {
    setBusy(true);
    setRevealed(false);
    setOut(['', '']);
    const picks = [all[a], all[b]];
    try {
      await Promise.all(picks.map((p, i) => stream(newId(), p.base, p.model, [{ role: 'user', content: prompt }], (d) => setOut((o) => { const c: [string, string] = [...o]; c[i] += d; return c; }))));
    } catch (e) {
      toast('error', (e as { message: string }).message);
    } finally {
      setBusy(false);
    }
  };
  const order = swap ? [1, 0] : [0, 1];
  return (
    <div className="stack">
      <p className="muted">Blind test: both models answer the same question. Replies are labelled A and B so the names do not sway you. Reveal when you have decided.</p>
      <div className="grid grid-2">
        {[{ v: a, set: setA, id: 'ca' }, { v: b, set: setB, id: 'cb' }].map((x, i) => (
          <Field key={x.id} label={`Contender ${i + 1}`} htmlFor={x.id}>
            <select id={x.id} className="select" value={x.v} onChange={(e) => x.set(Number(e.target.value))}>
              {all.map((m, k) => <option key={m.label} value={k}>{m.label}</option>)}
            </select>
          </Field>
        ))}
      </div>
      <Field label="Question" htmlFor="cmp-q"><textarea id="cmp-q" className="textarea" value={prompt} onChange={(e) => setPrompt(e.target.value)} /></Field>
      <div className="btn-row"><Button variant="primary" busy={busy} disabled={!prompt.trim() || all.length < 1} icon={<Columns2 aria-hidden="true" />} onClick={run}>Ask both</Button>{out[0] && <Button onClick={() => setRevealed(true)}>Reveal names</Button>}</div>
      <div className="grid grid-2">
        {order.map((idx, pos) => (
          <section key={pos} className="card" aria-label={`Reply ${pos === 0 ? 'A' : 'B'}`}>
            <h3>Reply {pos === 0 ? 'A' : 'B'}{revealed ? `: ${all[idx === 0 ? a : b]?.label}` : ''}</h3>
            <div style={{ whiteSpace: 'pre-wrap' }}>{out[idx] || (busy ? <span className="spinner" aria-label="Waiting" /> : <span className="muted">No reply yet.</span>)}</div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function Studio() {
  const { navigate, settings, toast } = useApp();
  const [tab, setTab] = useState<Tab>('chat');
  const eps = useLoad(() => api.aiDiscover(), []);
  return (
    <>
      <PageHead
        title="Private AI Studio"
        intro="Chat with AI models that run on your own computer through Ollama, LM Studio or llama.cpp. Nothing you type leaves this machine."
        helpTopic="ai-studio"
        onHelp={(t) => navigate('help', { helpTopic: t })}
        actions={<Button icon={<ExternalLink aria-hidden="true" />} onClick={() => api.openStudioWindow().catch((e) => toast('error', e.message))} tip="Open the complete GlobalBoost Studio (Compare, Write, Maps, Triggers and more) in its own private window">Open full Studio</Button>}
      />
      <div className="row" style={{ marginBottom: '1rem' }}>
        <Pill kind="ok" icon={<Lock aria-hidden="true" />} tip="The wallet only connects to model servers on this computer (or your own network if you allow it in Settings).">Local and private</Pill>
        <Pill kind={settings?.ai.web_search ? 'warn' : 'ok'} icon={<Search aria-hidden="true" />} tip="Web search sends search words to a search service. It is off unless you turn it on in Settings.">Web search {settings?.ai.web_search ? 'on' : 'off'}</Pill>
        <span className="spacer" />
        <Button size="sm" icon={<RefreshCw aria-hidden="true" />} onClick={() => eps.reload()}>Look for models again</Button>
      </div>
      {eps.loading && !eps.data && <div className="skeleton" style={{ height: '8rem' }} />}
      {eps.data && eps.data.length === 0 && (
        <Callout kind="info" title="No model server found on this computer">
          <p>Install <strong>Ollama</strong> (ollama.com), then run <code>ollama pull llama3.2</code> in a terminal, and select <em>Look for models again</em>. LM Studio and llama.cpp work too: start their local server.</p>
        </Callout>
      )}
      {eps.data && eps.data.length > 0 && (
        <>
          <Tabs<Tab> label="Studio tools" value={tab} onChange={setTab} tabs={[{ id: 'chat', label: 'Chat', icon: <MessageSquare aria-hidden="true" /> }, { id: 'compare', label: 'Compare models', icon: <Columns2 aria-hidden="true" /> }]} />
          {tab === 'chat' && <TabPanel id="chat"><Chat endpoints={eps.data} /></TabPanel>}
          {tab === 'compare' && <TabPanel id="compare"><Compare endpoints={eps.data} /></TabPanel>}
        </>
      )}
      <p className="small faint" style={{ marginTop: '1.5rem' }}><Bot size={14} aria-hidden="true" /> Built on GlobalBoost Studio (bitbucket.org/globalboost/globalboost-studio), MIT licensed.</p>
    </>
  );
}
