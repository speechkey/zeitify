// "Toggle Timer": stop the running timer, or resume the most recently worked task.
import { showHUD } from "@raycast/api";
import { client, loadCatalog, showError, startTimer, stopTimer } from "./api";
import { recentTasks } from "./lib/catalog";

export default async function Command() {
  try {
    const timer = await client().timer();
    if (timer.running) {
      await stopTimer("", "hud");
      return;
    }
    const [last] = recentTasks(await loadCatalog(), 1);
    if (!last) {
      await showHUD("Nothing to resume: no task has time yet");
      return;
    }
    await startTimer(last.task.id, `${last.task.name} (${last.project.name})`, "", "hud");
  } catch (err) {
    await showError(err, "Could not toggle the timer", "hud");
  }
}
