// useLoad against a loader the test controls: what it shows, and what happens when the
// answer comes after the screen that asked for it has gone.
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { useLoad } from './useLoad';

afterEach(cleanup);

describe('useLoad', () => {
  it('shows loading, then what the loader returned', async () => {
    function Shown() {
      const { data, loading } = useLoad(() => Promise.resolve('ready'), []);
      return <p>{loading ? 'loading' : data}</p>;
    }
    render(<Shown />);
    expect(await screen.findByText('ready')).toBeTruthy();
  });

  it('shows the error when the loader fails', async () => {
    function Shown() {
      const { error, loading } = useLoad<string>(() => Promise.reject({ code: 'nope', message: 'It did not load' }), []);
      return <p>{loading ? 'loading' : error?.message}</p>;
    }
    render(<Shown />);
    expect(await screen.findByText('It did not load')).toBeTruthy();
  });

  // CI once failed with "window is not defined" from this hook: a test had finished and its
  // page had been taken down while a load was still on its way, and the late answer tried
  // to set state. Nothing may be set once the screen is gone.
  it('a load that answers after its screen is gone changes nothing', async () => {
    const answers: Array<(value: string) => void> = [];
    const loader = () => new Promise<string>((resolve) => answers.push(resolve));
    let reload!: () => Promise<void>;
    function Shown() {
      const load = useLoad(loader, []);
      reload = load.reload;
      return <p>{load.loading ? 'loading' : load.data}</p>;
    }
    const { unmount } = render(<Shown />);
    expect(screen.getByText('loading')).toBeTruthy();
    // A second load, started by hand, so the test holds its promise and sees how it ends.
    let second!: Promise<void>;
    act(() => {
      second = reload();
    });
    unmount();

    // Take the page away the way the end of a test file does, then let both loads answer.
    const page = Object.getOwnPropertyDescriptor(globalThis, 'window')!;
    Reflect.deleteProperty(globalThis, 'window');
    try {
      expect(answers.length).toBe(2);
      for (const answer of answers) answer('late');
      await expect(second).resolves.toBeUndefined();
      // Asking again for a screen that is gone does nothing either.
      await expect(reload()).resolves.toBeUndefined();
      expect(answers.length).toBe(2);
    } finally {
      Object.defineProperty(globalThis, 'window', page);
    }
  });
});
