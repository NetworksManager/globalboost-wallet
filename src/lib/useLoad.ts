import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppError } from './types';

/** Load data from the backend with loading and error state. `deps` re-run the loader. */
export function useLoad<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [loading, setLoading] = useState(true);
  // A load can answer after the screen that asked has gone (the user moved on, or a test
  // ended). Nothing is set then: there is nobody to show it to.
  const shown = useRef(false);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const run = useCallback(loader, deps);
  const reload = useCallback(async () => {
    if (!shown.current) return;
    setLoading(true);
    try {
      const value = await run();
      if (!shown.current) return;
      setData(value);
      setError(null);
    } catch (e) {
      if (shown.current) setError(e as AppError);
    } finally {
      if (shown.current) setLoading(false);
    }
  }, [run]);
  useEffect(() => {
    reload();
  }, [reload]);
  return { data, error, loading, reload, setData };
}
