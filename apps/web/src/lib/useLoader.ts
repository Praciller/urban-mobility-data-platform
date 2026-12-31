import { useEffect, useState } from "react";

export type Loader<ValueT> = (signal: AbortSignal) => Promise<ValueT>;

interface Outcome<ValueT> {
  load: Loader<ValueT>;
  reloadToken: number;
  value: ValueT | null;
  error: string | null;
}

/**
 * Runs `load` when it or `reloadToken` changes and aborts the run it replaces. The previous value
 * stays available while the next one loads. Callers must keep `load` stable with `useCallback`.
 */
export function useLoader<ValueT>(load: Loader<ValueT>, reloadToken: number) {
  const [outcome, setOutcome] = useState<Outcome<ValueT> | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    function settle(value: ValueT | null, error: string | null): void {
      if (!controller.signal.aborted) setOutcome({ load, reloadToken, value, error });
    }

    load(controller.signal).then(
      (value) => settle(value, null),
      (caught: unknown) =>
        settle(null, caught instanceof Error ? caught.message : "Unable to load dashboard data"),
    );
    return () => controller.abort();
  }, [load, reloadToken]);

  const isLoading = outcome?.load !== load || outcome.reloadToken !== reloadToken;
  return {
    value: outcome?.value ?? null,
    error: isLoading ? null : outcome.error,
    isLoading,
  };
}
