// "Stop Timer": stops the running timer; the optional argument replaces the timer's note.
import type { LaunchProps } from "@raycast/api";
import { stopTimer } from "./api";

export default async function Command(props: LaunchProps<{ arguments: Arguments.StopTimer }>) {
  await stopTimer(props.arguments.note?.trim() ?? "", "hud");
}
