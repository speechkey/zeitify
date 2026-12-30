// Shapes of the Zeitify REST API (see backend/*.go and the README "REST API" section).
// Times are unix seconds, durations minutes.

export interface Category {
  id: number;
  name: string;
  archived: boolean;
  project_count: number;
}

export interface Project {
  id: number;
  name: string;
  category_id: number | null;
  color: string;
  due_date: string | null;
  hourly_rate: number | null;
  planned_budget: number | null;
  planned_minutes: number | null;
  tracking_mode: "slot" | "cluster" | null;
  copy_tasks_from: number | null;
  archived: boolean;
  effectively_archived: boolean;
  last_worked: number | null;
  total_minutes: number;
}

export interface Task {
  id: number;
  project_id: number;
  name: string;
  due_date: string | null;
  hourly_rate: number | null;
  planned_minutes: number | null;
  rounding_minutes: number | null;
  rounding_method: "down" | "nearest" | "up" | null;
  billable: boolean;
  archived: boolean;
  customer_account: string;
  effectively_archived: boolean;
  last_worked: number | null;
  total_minutes: number;
}

export interface Entry {
  id: number;
  task_id: number;
  start: number;
  end: number;
  duration: number;
  note: string;
  task_name: string;
  project_id: number;
  project_name: string;
  project_color: string;
  tracking_mode: "slot" | "cluster";
  category_name: string | null;
}

export interface EntryInput {
  task_id: number;
  start: number;
  end: number;
  duration: number;
  note: string;
}

export interface TimerState {
  running: boolean;
  task_id?: number;
  started_at?: number;
  task_name?: string;
  project_id?: number;
  project_name?: string;
  project_color?: string;
  note: string;
}

/** One /api/search result: all entries of a task that share the same note. */
export interface NoteMatch {
  note: string;
  task_id: number;
  task_name: string;
  project_id: number;
  project_name: string;
  project_color: string;
  category_name: string | null;
  effectively_archived: boolean;
  count: number;
  total_minutes: number;
  last_used: number;
  entry_ids: number[];
}
