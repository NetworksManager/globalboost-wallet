// Inscribing in the full app, against the pretend backend (src/lib/mock.ts), which applies
// the same checks and wording as src-tauri/src/commands/inscribe.rs. The mock wallet
// starts locked. The transaction logic itself is tested against GlobalBoost Core in
// crates/bsty-ordinals/tests/regtest.rs.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke, MOCK_MESSAGING_KEY, resetMockInscribe } from '../../lib/mock';
import type { PsbtView, Settings } from '../../lib/types';
import { PsbtDetails } from '../wallet/PsbtDetails';
import * as image from '../../lib/image';

beforeEach(async () => {
  resetMockInscribe();
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true, tor: { ...s.tor, mode: 'builtin' }, ordinals: { ...s.ordinals, broadcast_tor_only: false } } });
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

const tick = (ms = 50) => act(() => new Promise((r) => setTimeout(r, ms)));

async function openInscribe() {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByRole('button', { name: /^Locked/ }, { timeout: 5000 });
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: /^Ordinals/ })));
  await tick();
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Inscribe' })));
  await screen.findByRole('heading', { name: 'What to inscribe' });
  // The node's fee estimate fills in the fee rate.
  await waitFor(() => expect(screen.getByText(/Your node: fast 4, normal 2, slow 1/)).toBeTruthy());
}

async function click(name: string | RegExp, within_?: HTMLElement) {
  const scope = within_ ? within(within_) : screen;
  await act(async () => fireEvent.click(scope.getByRole('button', { name })));
}

/** Choose an option of a segmented control (role radio). */
async function choose(name: string) {
  await act(async () => fireEvent.click(screen.getByRole('radio', { name })));
}

async function unlock() {
  const d = await screen.findByRole('dialog', { name: 'Unlock your wallet' });
  fireEvent.change(within(d).getByLabelText('Wallet password'), { target: { value: 'secret password' } });
  await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Unlock for 5 minutes' })));
}

// jsdom's Blob has no arrayBuffer().
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise((resolve) => { const r = new FileReader(); r.onload = () => resolve(r.result as ArrayBuffer); r.readAsArrayBuffer(this); });
};

// The drawing needs a canvas, which jsdom does not have: see tools/e2e/image_resize.py.
describe('pictures to inscribe', () => {
  const small = { src: `data:image/jpeg;base64,${btoa('small copy')}`, type: 'image/jpeg' as const, bytes: 10, width: 1800, height: 1350 };
  const chooseFile = async (f: File) => {
    await choose('Image or file');
    await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [f] } }); });
  };
  beforeEach(() => {
    URL.createObjectURL ??= () => 'blob:original';
    URL.revokeObjectURL ??= () => {};
  });
  afterEach(() => vi.restoreAllMocks());

  it('makes a large photo smaller, and the original can still be chosen', async () => {
    vi.spyOn(image, 'imageSize').mockResolvedValue({ width: 4000, height: 3000 });
    const downsize = vi.spyOn(image, 'downsizeImage').mockResolvedValue(small);
    await openInscribe();
    await chooseFile(new File([new Uint8Array(200_000)], 'photo.png', { type: 'image/png' }));
    expect(await screen.findByText('This picture was made smaller')).toBeTruthy();
    expect(screen.getByText(/The original is 4000 × 3000 pixels \(195\.3 KB\)\. The smaller copy is 1800 × 1350 pixels \(10 bytes\)/)).toBeTruthy();
    expect((screen.getByLabelText('Content type') as HTMLInputElement).value).toBe('image/jpeg');
    expect(downsize.mock.calls[0][1]!.maxBytes).toBeLessThan(390_000);

    await choose('Original');
    expect(screen.getByText('The original will be inscribed')).toBeTruthy();
    expect((screen.getByLabelText('Content type') as HTMLInputElement).value).toBe('image/png');
    expect(screen.getByText('(195.3 KB)', { selector: '.muted' })).toBeTruthy();
    await choose('Smaller copy');
    expect((screen.getByLabelText('Content type') as HTMLInputElement).value).toBe('image/jpeg');
  });

  it('does not offer an original that cannot fit in one inscription', async () => {
    vi.spyOn(image, 'imageSize').mockResolvedValue({ width: 4000, height: 3000 });
    vi.spyOn(image, 'downsizeImage').mockResolvedValue(small);
    await openInscribe();
    await chooseFile(new File([new Uint8Array(500_000)], 'photo.jpg', { type: 'image/jpeg' }));
    expect(await screen.findByText(/The original does not fit/)).toBeTruthy();
    expect(screen.queryByRole('radio', { name: 'Original' })).toBeNull();
  });

  it('keeps small pictures, animations and SVG byte for byte', async () => {
    vi.spyOn(image, 'imageSize').mockResolvedValue({ width: 600, height: 600 });
    const downsize = vi.spyOn(image, 'downsizeImage').mockResolvedValue(small);
    await openInscribe();
    for (const [name, type] of [['art.jpg', 'image/jpeg'], ['dance.gif', 'image/gif'], ['logo.svg', 'image/svg+xml']]) {
      await chooseFile(new File(['pixels'], name, { type }));
      expect(await screen.findByText(name)).toBeTruthy();
      expect((screen.getByLabelText('Content type') as HTMLInputElement).value).toBe(type);
      expect(screen.getByText('(6 bytes)')).toBeTruthy();
    }
    expect(downsize).not.toHaveBeenCalled();
    expect(screen.queryByText('This picture was made smaller')).toBeNull();
  });
});

describe('inscribing', () => {
  it('text: prepare, review what becomes public, sign after unlocking, broadcast', async () => {
    await openInscribe();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'Ownership. Liberty. Privacy.' } });
    await click('Prepare and review');
    const heading = await screen.findByRole('heading', { name: 'Your inscription' }, { timeout: 3000 });
    expect(within(heading.closest('section')!).getByText('Not signed yet')).toBeTruthy();
    expect(screen.getByText(/anyone can view it, forever/)).toBeTruthy();
    expect(screen.getByText(/Which of your coins paid for it/)).toBeTruthy();
    expect(screen.getByText('Broadcast over Tor')).toBeTruthy();
    // The commit and the reveal are explained like any other transaction.
    expect(screen.getByText(/^Commit$/, { selector: 'strong' })).toBeTruthy();
    expect(screen.getByText(/^Reveal 1$/, { selector: 'strong' })).toBeTruthy();
    expect(screen.getAllByText('Inscriptions this creates').length).toBe(1);

    await click('Sign');
    await unlock();
    expect(await screen.findByText('Signed, not sent yet', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByText('Inscription id')).toBeTruthy();

    await click('Broadcast now');
    const d = await screen.findByRole('dialog', { name: 'Broadcast now?' });
    expect(within(d).getByText(/Public inscriptions can be read by anyone, forever/)).toBeTruthy();
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Yes, broadcast now' })));
    // Lands on "Created by me" with the new record.
    expect(await screen.findByText('Waiting to be mined', {}, { timeout: 3000 })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'Created by me' }).getAttribute('aria-selected')).toBe('true');
    const recs = (await invoke('ord_inscribe_records')) as { status: string }[];
    expect(recs.map((r) => r.status)).toEqual(['broadcast']);
  });

  it('explains problems before anything is sent', async () => {
    await openInscribe();
    await click('Prepare and review');
    expect(await screen.findByText('Write something to inscribe.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'hello' } });
    await choose('Another address');
    fireEvent.change(screen.getByLabelText('Receiving address'), { target: { value: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' } });
    await choose('Private note');
    fireEvent.change(screen.getByLabelText("Recipients' messaging keys"), { target: { value: 'npub1notakey' } });
    await tick();
    expect(screen.getByText(/is not a messaging key/)).toBeTruthy();
    expect(screen.getByLabelText('Receiving address').closest('.field')?.querySelector('[role="alert"]')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Your inscription' })).toBeNull();
  });

  it('private note: asks to unlock for the messaging key and shows what stays hidden', async () => {
    await openInscribe();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'the meeting is at noon' } });
    await choose('Private note');
    fireEvent.change(screen.getByLabelText("Recipients' messaging keys"), { target: { value: MOCK_MESSAGING_KEY } });
    await click('Prepare and review');
    await unlock();
    expect(await screen.findByRole('heading', { name: 'Your inscription' }, { timeout: 3000 })).toBeTruthy();
    expect(screen.getAllByText('Private note').length).toBeGreaterThan(0);
    expect(screen.getByText('Only the recipients can see')).toBeTruthy();
    expect(screen.getByText('The content, its real type and its metadata')).toBeTruthy();
    expect(screen.getByText(/2 messaging key\(s\) can open it/)).toBeTruthy();
    expect(screen.queryByText(/anyone can view it, forever/)).toBeNull();
  });

  it('refuses to broadcast without Tor when Settings say so', async () => {
    const s = (await invoke('get_settings')) as Settings;
    await invoke('save_settings', { settings: { ...s, tor: { ...s.tor, mode: 'off' }, ordinals: { ...s.ordinals, broadcast_tor_only: true } } });
    await openInscribe();
    fireEvent.change(screen.getByLabelText('Text'), { target: { value: 'hello' } });
    await click('Prepare and review');
    await screen.findByRole('heading', { name: 'Your inscription' }, { timeout: 3000 });
    await click('Sign');
    await unlock();
    await screen.findByText('Signed, not sent yet', {}, { timeout: 3000 });
    expect(screen.getAllByText(/broadcasting is blocked until the node uses Tor/).length).toBeGreaterThan(0);
    expect((screen.getByRole('button', { name: 'Broadcast now' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Broadcast later' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('opens a private note held by the wallet with a passphrase', async () => {
    await openInscribe();
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'My inscriptions' })));
    const card = await screen.findByRole('button', { name: /Open inscription New/ }, { timeout: 3000 });
    expect(within(card).getAllByText('Private note').length).toBeGreaterThan(0);
    await act(async () => fireEvent.click(card));
    const d = await screen.findByRole('dialog', { name: 'New inscription' });
    fireEvent.change(within(d).getByLabelText('Or the passphrase'), { target: { value: 'wrong passphrase!' } });
    await click('Open with passphrase', d);
    expect(await within(d).findByText('wrong passphrase')).toBeTruthy();
    fireEvent.change(within(d).getByLabelText('Or the passphrase'), { target: { value: 'correct horse battery staple' } });
    await click('Open with passphrase', d);
    expect(await within(d).findByText(/Meet at the usual place at noon/)).toBeTruthy();
    expect(within(d).getByText('Opened on this computer')).toBeTruthy();
  });

  it('shows the messaging key after unlocking', async () => {
    await openInscribe();
    await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'Created by me' })));
    expect(await screen.findByText('Nothing created yet')).toBeTruthy();
    await click('Show my messaging key');
    await unlock();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copy key' })).toBeTruthy());
    expect(screen.getAllByText(MOCK_MESSAGING_KEY).length).toBeGreaterThan(0);
  });
});

describe('transaction review', () => {
  const base: PsbtView = {
    psbt: 'cHNidP8=', txid: 'ab'.repeat(32), inputs: [{ outpoint: 'cd'.repeat(32) + ':0', amount: 20_000, address: null, mine: false, signed: true, label: 'Commit for inscription 1', inscriptions: [] }],
    outputs: [{ index: 0, address: 'gb1pexample', script_type: 'witness_v1_taproot', amount: 10_000, mine: true, change: false, label: null }],
    fee: 10_000, vsize: 200, fee_rate: 50, complete: true, next: 'extractor', signed_inputs: 1, replaceable: true, locktime: 0, inscription_flows: [],
    new_inscriptions: [{ input: 0, content_type: 'image/png', size: 2048, sealed: false, parents: [], delegate: null, to: 'output', output_index: 0, to_own_wallet: true, revealed: true }],
    warnings: [], sending_total: 0,
  };

  it('lists inscriptions a transaction creates and where they land', () => {
    render(<PsbtDetails view={base} unit="BSTY" />);
    expect(screen.getByRole('heading', { name: 'Inscriptions this creates' })).toBeTruthy();
    const item = screen.getByRole('heading', { name: 'Inscriptions this creates' }).parentElement!.querySelector('li')!;
    expect(item.textContent).toMatch(/image\/png, 2\.0 KB, from input #0 goes to output #0 \(this wallet\)/);
  });

  it('marks a new inscription that would go to fees', () => {
    render(<PsbtDetails view={{ ...base, new_inscriptions: [{ ...base.new_inscriptions[0], to: 'fee', output_index: null }] }} unit="BSTY" idPrefix="t2" />);
    expect(screen.getByText('is paid to the miner and lost')).toBeTruthy();
  });
});
