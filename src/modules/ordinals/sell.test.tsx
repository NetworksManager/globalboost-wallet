// "List for sale" in the full app, and the viewer's handling of each content type,
// against the pretend backend. The offer checks themselves are tested in
// src-tauri/src/commands/market.rs and against GlobalBoost Core in market_regtest.rs.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke, MOCK_SIGNED_OFFER, resetMockInscribe } from '../../lib/mock';
import type { Settings } from '../../lib/types';
import { InscriptionContent, saveName } from './Viewer';

beforeEach(async () => {
  resetMockInscribe();
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true } });
});
afterEach(cleanup);

async function openSell() {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByRole('button', { name: /^Locked/ }, { timeout: 5000 });
  const nav = document.querySelector('nav.nav') as HTMLElement;
  await act(async () => fireEvent.click(within(nav).getByRole('button', { name: /^Ordinals/ })));
  await act(async () => fireEvent.click(screen.getByRole('tab', { name: 'List for sale' })));
}

const paste = (text: string) => fireEvent.change(screen.getByLabelText('Offer from the marketplace'), { target: { value: text } });
const click = (name: string) => act(async () => fireEvent.click(screen.getByRole('button', { name })));

describe('list for sale', () => {
  it('reviews the offer, unlocks, signs and shows the result to copy', async () => {
    await openSell();
    paste('walletprocesspsbt "cHNidP8BAA==" true "SINGLE|ANYONECANPAY"');
    await click('Review offer');
    expect(await screen.findByRole('heading', { name: 'What you are selling' })).toBeTruthy();
    expect(screen.getByText('This wallet')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Signed offer (PSBT)' })).toBeNull();
    await click('Sign offer');
    const d = await screen.findByRole('dialog', { name: 'Unlock your wallet' });
    fireEvent.change(within(d).getByLabelText('Wallet password'), { target: { value: 'secret password' } });
    await act(async () => fireEvent.click(within(d).getByRole('button', { name: 'Unlock for 5 minutes' })));
    const out = (await screen.findByLabelText('Signed offer (PSBT)')) as HTMLTextAreaElement;
    expect(out.value).toBe(MOCK_SIGNED_OFFER);
    expect(screen.getByRole('button', { name: 'Copy signed offer' })).toBeTruthy();
    // Editing the input discards the review and the signature.
    paste('something else');
    expect(screen.queryByRole('heading', { name: 'What you are selling' })).toBeNull();
  });

  it('needs an explicit yes before paying an address outside the wallet', async () => {
    await openSell();
    paste('cHNidP8BAA== external');
    await click('Review offer');
    const sign = (await screen.findByRole('button', { name: 'Sign offer' })) as HTMLButtonElement;
    expect(sign.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox'));
    expect(sign.disabled).toBe(false);
  });

  it('shows why an offer is refused', async () => {
    await openSell();
    paste('not a psbt');
    await click('Review offer');
    expect((await screen.findByRole('alert')).textContent).toContain('cHNidP8');
  });
});

describe('viewer', () => {
  const id = 'a'.repeat(64) + 'i0';

  it('opens a PDF in a script-only sandbox and talks only to that frame', async () => {
    render(<InscriptionContent id={id} kind="pdf" number={1} contentType="application/pdf" contentLength={1000} />);
    const frame = screen.getByTitle('Inscription number 1');
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    // A message from any other window is ignored; one from the frame is acted on.
    await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'pdf-error' }, source: window })); });
    expect(screen.queryByRole('button', { name: 'Save a copy' })).toBeNull();
    await act(async () => { window.dispatchEvent(new MessageEvent('message', { data: { type: 'pdf-error' }, source: (frame as HTMLIFrameElement).contentWindow })); });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save a copy' })).toBeTruthy());
  });

  it('keeps HTML in a script-only sandbox', () => {
    render(<InscriptionContent id={id} kind="html" number={2} contentType="text/html;charset=utf-8" />);
    expect(screen.getByTitle('Inscription number 2').getAttribute('sandbox')).toBe('allow-scripts');
  });

  it('offers a copy of unsupported and very large content, but not inside a card', () => {
    const { unmount } = render(<InscriptionContent id={id} kind="other" number={3} contentType="application/zip" contentLength={10} />);
    expect(screen.getByText(/application\/zip/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Save a copy' })).toBeTruthy();
    unmount();
    const big = render(<InscriptionContent id={id} kind="pdf" number={4} contentType="application/pdf" contentLength={9 * 1024 * 1024} />);
    expect(screen.getByText('Too large to preview')).toBeTruthy();
    big.unmount();
    render(<InscriptionContent id={id} kind="other" number={5} contentType="application/zip" compact />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('never suggests a file name that runs when opened', () => {
    expect(saveName(id, 'text/html;charset=utf-8')).toBe('inscription-aaaaaaaa.html.txt');
    expect(saveName(id, 'image/svg+xml')).toBe('inscription-aaaaaaaa.svg.txt');
    expect(saveName(id, 'application/x-msdownload')).toBe('inscription-aaaaaaaa.bin');
    expect(saveName(id, 'application/pdf')).toBe('inscription-aaaaaaaa.pdf');
  });
});
