// "Open Zeitify": opens the web app, optionally on a given screen.
import type { LaunchProps } from "@raycast/api";
import { openScreen, showError } from "./api";
import type { Screen } from "./lib/links";

export default async function Command(props: LaunchProps<{ arguments: Arguments.OpenZeitify }>) {
  try {
    await openScreen((props.arguments.screen || "projects") as Screen);
  } catch (err) {
    await showError(err, "Could not open Zeitify", "hud");
  }
}
