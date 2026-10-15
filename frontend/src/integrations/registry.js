/*
 * Frontend side of the integration plugins. The backend plugin (e.g. "jira-cloud") fetches data;
 * a frontend plugin of the same type decides how it is shown. Plugins register themselves:
 *
 *   register('jira-cloud', { name: 'Jira Cloud', shortName: 'Jira', Icon, ... })
 *
 * and are imported once in integrations/index.js. Core components only use pluginFor(type); a
 * type without a frontend plugin gets the generic presentation, so every backend plugin works.
 *
 * Plugin fields (all optional except name):
 *   name                  display name, e.g. "Jira Cloud"
 *   shortName             for short labels, e.g. "Jira" in "Refresh Jira data" (default: name)
 *   Icon                  an icon component (from ../icons)
 *   referencePlaceholder  placeholder of the task's reference field
 *   referenceHint         shown under the empty reference field (e.g. how it is inferred)
 *   TaskBadge             ({ task }) → inline content on task rows (reference, summary, …)
 *   MetadataView          ({ task }) → the fetched metadata in the task form
 */
import { GenericMetadataView, GenericTaskBadge } from './generic'
import { Link } from '../icons'

const plugins = new Map()

const generic = {
  name: 'Integration',
  Icon: Link,
  referencePlaceholder: '',
  TaskBadge: GenericTaskBadge,
  MetadataView: GenericMetadataView,
}

export function register(type, plugin) {
  if (plugins.has(type)) throw new Error(`integration plugin "${type}" registered twice`)
  if (!plugin?.name) throw new Error(`integration plugin "${type}" needs a name`)
  plugins.set(type, plugin)
}

/** The plugin for a backend integration type, completed with the generic defaults. */
export function pluginFor(type) {
  const plugin = plugins.get(type) || { name: type || generic.name }
  return { ...generic, shortName: plugin.shortName || plugin.name, ...plugin }
}

/** Registered types (for tests and diagnostics). */
export const registeredTypes = () => [...plugins.keys()].sort()
