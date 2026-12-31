import { useEffect, useState } from "react";

export type Loader<ValueT> = (signal: AbortSignal) => Promise<ValueT>;

/**
 * Runs `load` when it or `reloadToken` changes and aborts the run it replaces. The previous value
 * stays available while the next one loads. Callers must keep `load` stable with `useCallback`,
 * and `load` must report failures in its value instead of rejecting.
 */
export function useLoader<ValueT>(load: Loader<ValueT>, reloadToken: number) {
  const [result, setResult] = useState<{
    load: Loader<ValueT>;
    reloadToken: number;
    value: ValueT;
  } | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then((value) => {
      if (!controller.signal.aborted) setResult({ load, reloadToken, value });
    });
    return () => controller.abort();
  }, [load, reloadToken]);

  return {
    value: result?.value ?? null,
    isLoading: result?.load !== load || result.reloadToken !== reloadToken,
  };
}
