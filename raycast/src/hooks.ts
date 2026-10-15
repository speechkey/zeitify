import { useCachedPromise } from "@raycast/utils";
import { useEffect, useState } from "react";
import { client, loadCatalog, showError } from "./api";
import { dayBounds } from "./lib/format";

const onError = (err: Error) => {
  showError(err);
};

/** Categories, projects and tasks, joined; cached between runs so lists open instantly. */
export function useCatalog() {
  return useCachedPromise(loadCatalog, [], { keepPreviousData: true, onError });
}

export function useTimer() {
  return useCachedPromise(() => client().timer(), [], { keepPreviousData: true, onError });
}

/** Server-side note search; empty queries return nothing. */
export function useNoteSearch(query: string, includeArchived: boolean) {
  return useCachedPromise(
    (q: string, archived: boolean) => (q.trim() ? client().searchNotes(q, archived) : Promise.resolve([])),
    [query, includeArchived],
    { keepPreviousData: true, onError },
  );
}

/** Entries of the local day `offsetDays` from today (0 = today). */
export function useDayEntries(offsetDays = 0, execute = true) {
  return useCachedPromise((offset: number) => client().entries(dayBounds(new Date(), offset)), [offsetDays], {
    keepPreviousData: true,
    execute,
    onError,
  });
}

/** Re-renders every `ms` (running timer clocks); returns the current time in seconds. */
export function useNow(ms: number) {
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() / 1000), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}
