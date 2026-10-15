// Minimal stand-in for @raycast/api: components render as plain elements carrying the props the
// tests care about (titles, sections, actions in order), so views can be rendered with
// react-dom/server and inspected without Raycast.
import { createElement, type ReactNode } from "react";

type P = Record<string, unknown> & { children?: ReactNode };
const anything = new Proxy({}, { get: (_t, key) => String(key) }) as Record<string, string>;
const el =
  (tag: string, pick: string[] = [], childProp = "children") =>
  (props: P) =>
    createElement(
      tag,
      Object.fromEntries(pick.filter((k) => props[k] !== undefined).map((k) => [`data-${k}`, String(props[k])])),
      props[childProp] as ReactNode,
    );

const accessoriesText = (props: P) =>
  ((props.accessories as { text?: string; tag?: string | { value: string } }[] | undefined) ?? [])
    .map((a) => a.text ?? (typeof a.tag === "string" ? a.tag : a.tag?.value))
    .filter(Boolean)
    .join(" | ");

const Item = (props: P) =>
  createElement(
    "item",
    {
      "data-title": String(props.title),
      "data-subtitle": String(props.subtitle ?? ""),
      "data-acc": accessoriesText(props),
    },
    props.actions as ReactNode,
  );

export const List = Object.assign(el("list", ["navigationTitle"]), {
  Item,
  Section: el("section", ["title", "subtitle"]),
  EmptyView: el("empty", ["title"]),
  Dropdown: Object.assign(() => null, { Item: () => null, Section: () => null }),
});
export const ActionPanel = Object.assign(el("actions"), { Section: el("actionsection") });
const action = el("action", ["title"]);
export const Action = Object.assign(action, {
  Push: action,
  CopyToClipboard: el("action", ["title"]),
  SubmitForm: action,
  Style: { Destructive: "destructive", Regular: "regular" },
});
export const MenuBarExtra = Object.assign(el("menubar", ["title", "tooltip"]), {
  Item: (props: P) => createElement("mitem", { "data-title": String(props.title) }),
  Section: el("msection", ["title"]),
  Submenu: el("submenu", ["title"]),
});
export const Form = Object.assign(el("form"), {
  TextField: () => null,
  TextArea: () => null,
  Dropdown: Object.assign(() => null, { Item: () => null }),
  DatePicker: Object.assign(() => null, { Type: { Date: "date" } }),
  Description: () => null,
});
export const Icon = anything;
export const Color = anything;
export const Keyboard = { Shortcut: { Common: anything } };
export const Alert = { ActionStyle: anything };
export const Toast = { Style: anything };
export const LaunchType = { UserInitiated: "userInitiated", Background: "background" };
export const getPreferenceValues = () => ({ serverUrl: "http://zeitify.test", recentCount: "5" });
const noop = async () => undefined;
export const showToast = noop;
export const showHUD = noop;
export const open = noop;
export const launchCommand = noop;
export const openExtensionPreferences = noop;
export const confirmAlert = async () => true;
export const useNavigation = () => ({ push: () => undefined, pop: () => undefined });
