// Raycast glue: preferences → client, browser, menu bar refresh, error and success feedback.
import {
  LaunchType,
  Toast,
  getPreferenceValues,
  launchCommand,
  open,
  openExtensionPreferences,
  showHUD,
  showToast,
} from "@raycast/api";
import { buildCatalog } from "./lib/catalog";
import { createClient, ZeitifyError } from "./lib/client";
import { fmtHM } from "./lib/format";
import type { Screen } from "./lib/links";
import { links } from "./lib/links";
import type { Entry, TimerState } from "./lib/types";

export function client() {
  const prefs = getPreferenceValues<Preferences>();
  return createClient({ baseUrl: prefs.serverUrl, username: prefs.username, password: prefs.password });
}

export async function loadCatalog() {
  const c = client();
  const [categories, projects, tasks] = await Promise.all([c.categories(), c.projects(), c.tasks()]);
  return buildCatalog(categories, projects, tasks);
}

/** Opens a web app URL ("#projects?task=9") in the configured browser (default: system browser). */
export async function openInZeitify(hash: string = links.screen("projects")) {
  const { browser } = getPreferenceValues<Preferences>();
  await open(client().url(hash), browser ?? undefined);
}

export const openScreen = (screen: Screen) => openInZeitify(links.screen(screen));

/** Re-renders the menu bar command right away instead of waiting for its interval. */
export async function refreshMenuBar() {
  try {
    await launchCommand({ name: "menu-bar", type: LaunchType.Background });
  } catch {
    // The menu bar command is disabled; nothing to refresh.
  }
}

export type Feedback = "toast" | "hud";

/**
 * Failure feedback. Toasts for unreachable servers and auth errors offer the preferences.
 * No-view commands (Raycast window closed) use a HUD instead.
 */
export async function showError(err: unknown, title = "Zeitify", feedback: Feedback = "toast") {
  const message = err instanceof Error ? err.message : String(err);
  if (feedback === "hud") {
    await showHUD(`${title}: ${message}`);
    return;
  }
  const needsSettings = err instanceof ZeitifyError && (err.unreachable || err.status === 401);
  await showToast({
    style: Toast.Style.Failure,
    title,
    message,
    primaryAction: needsSettings
      ? { title: "Open Extension Preferences", onAction: () => openExtensionPreferences() }
      : undefined,
    secondaryAction: needsSettings ? { title: "Open in Browser", onAction: () => openInZeitify() } : undefined,
  });
}

async function success(title: string, feedback: Feedback) {
  if (feedback === "hud") await showHUD(title);
  else await showToast({ style: Toast.Style.Success, title });
}

/** Starts the timer on a task (stopping and recording a running one). Returns the new state. */
export async function startTimer(taskId: number, label: string, note = "", feedback: Feedback = "toast") {
  try {
    const state = await client().startTimer(taskId, note);
    await refreshMenuBar();
    await success(`Started ${label}${note ? ` · ${note}` : ""}`, feedback);
    return state;
  } catch (err) {
    await showError(err, "Could not start the timer", feedback);
    return null;
  }
}

/** Stops the running timer; `note` (if non-empty) replaces the timer's note. */
export async function stopTimer(note = "", feedback: Feedback = "toast"): Promise<Entry | null> {
  try {
    const { entry } = await client().stopTimer(note);
    await refreshMenuBar();
    await success(entry ? `Stopped ${entry.task_name} · ${fmtHM(entry.duration)}` : "No timer was running", feedback);
    return entry;
  } catch (err) {
    await showError(err, "Could not stop the timer", feedback);
    return null;
  }
}

export async function setTimerNote(note: string): Promise<TimerState | null> {
  try {
    const state = await client().setTimerNote(note);
    await refreshMenuBar();
    await success(note ? "Note updated" : "Note cleared", "toast");
    return state;
  } catch (err) {
    await showError(err, "Could not update the note");
    return null;
  }
}
