// Art on printed paper wallets. The resizing itself needs a canvas, which jsdom does not
// have, so it is replaced here and tested in a real browser by tools/e2e/image_resize.py.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { AppProvider } from '../../lib/appstate';
import { App } from '../../App';
import { invoke } from '../../lib/mock';
import type { Settings } from '../../lib/types';
import * as image from '../../lib/image';

const ICON = '/brand/globalboost-icon.png';
const ART = 'data:image/jpeg;base64,YXJ0';
const small = (src: string) => ({ src, type: 'image/jpeg' as const, bytes: 3, width: 1800, height: 1350 });

beforeEach(async () => {
  const s = (await invoke('get_settings')) as Settings;
  await invoke('save_settings', { settings: { ...s, first_run_done: true } });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.documentElement.removeAttribute('style');
  document.documentElement.removeAttribute('data-theme');
});

const photo = () => new File(['photo'], 'photo.jpg', { type: 'image/jpeg' });
const fileInput = () => document.querySelector('input[type="file"][accept="image/*"]') as HTMLInputElement;
const choose = (f: File) => act(async () => { fireEvent.change(fileInput(), { target: { files: [f] } }); });
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
const pictures = (selector: string) => [...document.querySelectorAll<HTMLImageElement>(`${selector} .mid img`)].map((i) => i.getAttribute('src'));

async function openPrint() {
  render(<AppProvider><App /></AppProvider>);
  await screen.findByRole('button', { name: /^Locked/ }, { timeout: 5000 });
  await act(async () => fireEvent.click(within(document.querySelector('nav.nav') as HTMLElement).getByRole('button', { name: /^Paper wallet/ })));
  const tab = await screen.findByRole('tab', { name: 'Print wallets' });
  await act(async () => fireEvent.click(tab));
  await click('Generate');
  await screen.findByRole('heading', { name: 'Preview' });
}

describe('art on printed wallets', () => {
  it('prints the GlobalBoost icon until art is added, then the art on every wallet', async () => {
    const downsize = vi.spyOn(image, 'downsizeImage').mockResolvedValue(small(ART));
    await openPrint();
    expect(pictures('.print-sheet')).toEqual([ICON, ICON, ICON]);

    const f = photo();
    await choose(f);
    expect(downsize).toHaveBeenCalledWith(f);
    expect(pictures('.print-sheet')).toEqual([ART, ART, ART]);
    expect(pictures('.stack')).toEqual([ART, ART, ART]);

    await act(async () => fireEvent.click(screen.getByRole('radio', { name: 'Show it all' })));
    expect(document.querySelector<HTMLImageElement>('.print-sheet img.art')!.style.objectFit).toBe('contain');

    await click('Remove art');
    expect(pictures('.print-sheet')).toEqual([ICON, ICON, ICON]);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add art' }));
  });

  it('takes a pasted picture and leaves pasted text alone', async () => {
    const downsize = vi.spyOn(image, 'downsizeImage').mockResolvedValue(small(ART));
    await openPrint();
    const paste = (files: File[]) => act(async () => { fireEvent.paste(document.body, { clipboardData: { files } }); });
    await paste([]);
    expect(downsize).not.toHaveBeenCalled();
    await paste([photo()]);
    expect(pictures('.print-sheet')).toEqual([ART, ART, ART]);
  });

  it('says what is wrong with a file and keeps the art that was there', async () => {
    await openPrint();
    await choose(new File(['hello'], 'notes.txt', { type: 'text/plain' }));
    expect(screen.getByRole('alert').textContent).toMatch(/not a picture/);
    expect(pictures('.print-sheet')).toEqual([ICON, ICON, ICON]);
  });

  it('shows that it is working, and the last picture chosen wins', async () => {
    const finish: ((src: string) => void)[] = [];
    vi.spyOn(image, 'downsizeImage').mockImplementation(() => new Promise((r) => finish.push((src) => r(small(src)))));
    await openPrint();
    await choose(photo());
    expect(screen.getByRole('button', { name: 'Add art' }).getAttribute('aria-busy')).toBe('true');
    expect(screen.getByText('Preparing the picture...')).toBeTruthy();
    await choose(photo());
    await act(async () => finish[1]('data:image/png;base64,c2Vjb25k'));
    await act(async () => finish[0](ART));
    await waitFor(() => expect(pictures('.print-sheet')[0]).toBe('data:image/png;base64,c2Vjb25k'));
    expect(screen.queryByText('Preparing the picture...')).toBeNull();
  });
});
