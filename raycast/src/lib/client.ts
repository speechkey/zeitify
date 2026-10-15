// Zeitify REST client. Pure TypeScript (no Raycast imports) so it can be unit-tested.
import type { Category, Entry, EntryInput, NoteMatch, Project, Task, TimerState } from "./types";

export interface ClientConfig {
  baseUrl: string;
  /** Basic Auth, for Zeitify behind a reverse proxy with authentication. */
  username?: string;
  password?: string;
  /** IANA zone sent as X-Timezone; the server uses it for "which day" decisions. */
  timeZone?: string;
}

export class ZeitifyError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** The server could not be reached at all (wrong URL, server down). */
    readonly unreachable = false,
  ) {
    super(message);
    this.name = "ZeitifyError";
  }
}

export type Client = ReturnType<typeof createClient>;

export function normalizeBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export function createClient(config: ClientConfig) {
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const timeZone = config.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;

  async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { "X-Timezone": timeZone };
    if (config.username) {
      const token = Buffer.from(`${config.username}:${config.password ?? ""}`).toString("base64");
      headers.Authorization = `Basic ${token}`;
    }
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let res: Response;
    try {
      res = await fetch(baseUrl + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (err) {
      const reason = err instanceof Error && err.cause instanceof Error ? err.cause.message : String(err);
      throw new ZeitifyError(`Can't reach Zeitify at ${baseUrl} (${reason})`, undefined, true);
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    let data: unknown = undefined;
    try {
      data = text ? JSON.parse(text) : undefined;
    } catch {
      // Not JSON: a proxy error page, wrong URL, …
    }
    if (!res.ok) {
      const message =
        (data as { error?: string } | undefined)?.error ??
        (res.status === 401 ? "Authentication failed: check username and password" : `${res.status} ${res.statusText}`);
      throw new ZeitifyError(message, res.status);
    }
    if (data === undefined) throw new ZeitifyError(`Unexpected response from ${baseUrl}${path}`, res.status);
    return data as T;
  }

  const query = (params: Record<string, string | number | boolean | null | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== null && v !== undefined && v !== "") q.set(k, String(v));
    }
    const s = q.toString();
    return s ? `?${s}` : "";
  };

  return {
    baseUrl,
    /** Absolute URL of a web app screen, e.g. url("#projects?task=9"). */
    url: (hash = "") => `${baseUrl}/${hash}`,

    categories: () => request<Category[]>("GET", "/api/categories"),
    projects: () => request<Project[]>("GET", "/api/projects"),
    tasks: () => request<Task[]>("GET", "/api/tasks"),

    updateCategory: (c: Category, patch: Partial<Category>) =>
      request<Category>("PUT", `/api/categories/${c.id}`, { name: c.name, archived: c.archived, ...patch }),
    // PUT replaces the whole object, so send the current values with the change.
    updateProject: (p: Project, patch: Partial<Project>) =>
      request<Project>("PUT", `/api/projects/${p.id}`, { ...p, ...patch }),
    updateTask: (t: Task, patch: Partial<Task>) => request<Task>("PUT", `/api/tasks/${t.id}`, { ...t, ...patch }),
    createTask: (projectId: number, name: string) =>
      request<Task>("POST", "/api/tasks", { project_id: projectId, name }),

    entries: (params: { from?: number; to?: number; project_id?: number; task_id?: number } = {}) =>
      request<Entry[]>("GET", `/api/entries${query(params)}`),
    entry: (id: number) => request<Entry>("GET", `/api/entries/${id}`),
    createEntry: (input: EntryInput) => request<Entry>("POST", "/api/entries", input),
    updateEntry: (id: number, input: EntryInput) => request<Entry>("PUT", `/api/entries/${id}`, input),
    deleteEntry: (id: number) => request<void>("DELETE", `/api/entries/${id}`),

    timer: () => request<TimerState>("GET", "/api/timer"),
    startTimer: (taskId: number, note = "") =>
      request<TimerState>("POST", "/api/timer/start", { task_id: taskId, note }),
    /** An empty note keeps the note stored on the running timer. */
    stopTimer: (note = "") => request<{ entry: Entry | null }>("POST", "/api/timer/stop", { note }),
    setTimerNote: (note: string) => request<TimerState>("PATCH", "/api/timer", { note }),

    /** Searches entry notes only (task/project/category names are searched client-side). */
    searchNotes: (q: string, includeArchived = false, limit = 50) =>
      request<NoteMatch[]>("GET", `/api/search${query({ q, include_archived: includeArchived ? 1 : null, limit })}`),
  };
}
