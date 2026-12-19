// "Create Task": create a task in any project, optionally starting its timer.
import type { LaunchProps } from "@raycast/api";
import { NewTaskForm } from "./components/forms";

export default function Command(props: LaunchProps<{ arguments: Arguments.CreateTask }>) {
  return <NewTaskForm name={props.arguments.name?.trim() ?? ""} isRoot />;
}
