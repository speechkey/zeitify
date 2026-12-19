// Menu bar: the running timer (elapsed h:mm + task), stop, recent tasks to switch to, today's total.
import {
  Icon,
  LaunchType,
  MenuBarExtra,
  getPreferenceValues,
  launchCommand,
  openExtensionPreferences,
} from "@raycast/api";
import { openInZeitify, openScreen, startTimer, stopTimer } from "./api";
import { useCatalog, useDayEntries, useTimer } from "./hooks";
import { recentTasks } from "./lib/catalog";
import { clock, fmtElapsed, fmtHM } from "./lib/format";
import { links } from "./lib/links";

const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export default function Command() {
  const { recentCount } = getPreferenceValues<Preferences.MenuBar>();
  const timer = useTimer();
  const catalog = useCatalog();
  const today = useDayEntries(0);

  const t = timer.data;
  const running = Boolean(t?.running && t.started_at);
  const now = Date.now() / 1000;
  const elapsedSeconds = running ? now - (t?.started_at ?? now) : 0;
  const todayMinutes = (today.data ?? []).reduce((s, e) => s + e.duration, 0) + Math.floor(elapsedSeconds / 60);
  const recent = catalog.data
    ? recentTasks(catalog.data, Number(recentCount ?? 5) + 1)
        .filter((item) => item.task.id !== t?.task_id)
        .slice(0, Number(recentCount ?? 5))
    : [];

  const reload = () => {
    timer.revalidate();
    today.revalidate();
    catalog.revalidate();
  };

  return (
    <MenuBarExtra
      isLoading={timer.isLoading || catalog.isLoading || today.isLoading}
      icon={running ? { source: Icon.Stopwatch, tintColor: t?.project_color } : Icon.Stopwatch}
      title={running ? `${fmtElapsed(elapsedSeconds)} ${truncate(t?.task_name ?? "", 18)}` : undefined}
      tooltip={running ? `${t?.task_name} · ${t?.project_name}` : "Zeitify: no timer running"}
    >
      {running && t ? (
        <MenuBarExtra.Section title={`${t.project_name} · since ${clock(t.started_at ?? 0)}`}>
          <MenuBarExtra.Item
            icon={Icon.Stop}
            title={`Stop ${t.task_name}`}
            subtitle={fmtElapsed(elapsedSeconds)}
            onAction={async () => (await stopTimer("", "hud"), reload())}
          />
          {t.note ? (
            <MenuBarExtra.Item
              icon={Icon.Text}
              title={truncate(t.note, 60)}
              onAction={() => openInZeitify(links.task(t.task_id ?? 0))}
            />
          ) : null}
        </MenuBarExtra.Section>
      ) : (
        <MenuBarExtra.Section>
          <MenuBarExtra.Item title="No timer running" />
        </MenuBarExtra.Section>
      )}

      <MenuBarExtra.Section title={running ? "Switch To" : "Start"}>
        {recent.map((item) => (
          <MenuBarExtra.Item
            key={item.task.id}
            icon={{ source: Icon.CircleFilled, tintColor: item.project.color }}
            title={item.task.name}
            subtitle={item.project.name}
            onAction={async () => (
              await startTimer(item.task.id, `${item.task.name} (${item.project.name})`, "", "hud"),
              reload()
            )}
          />
        ))}
        <MenuBarExtra.Item
          icon={Icon.MagnifyingGlass}
          title="Search Task…"
          onAction={() => launchCommand({ name: "zeitify", type: LaunchType.UserInitiated })}
        />
      </MenuBarExtra.Section>

      <MenuBarExtra.Section>
        <MenuBarExtra.Item
          icon={Icon.Calendar}
          title={`Today: ${fmtHM(todayMinutes)}`}
          onAction={() => openScreen("entries")}
        />
        <MenuBarExtra.Item
          icon={Icon.NewDocument}
          title="Create Task…"
          onAction={() => launchCommand({ name: "create-task", type: LaunchType.UserInitiated })}
        />
        <MenuBarExtra.Submenu icon={Icon.Globe} title="Open Zeitify">
          <MenuBarExtra.Item title="Projects" onAction={() => openScreen("projects")} />
          <MenuBarExtra.Item title="Time Entries" onAction={() => openScreen("entries")} />
          <MenuBarExtra.Item title="Analytics" onAction={() => openScreen("analytics")} />
        </MenuBarExtra.Submenu>
      </MenuBarExtra.Section>

      <MenuBarExtra.Section>
        <MenuBarExtra.Item icon={Icon.Gear} title="Preferences…" onAction={openExtensionPreferences} />
      </MenuBarExtra.Section>
    </MenuBarExtra>
  );
}
