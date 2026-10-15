// Frontend integration plugins. Each module registers itself (see registry.js); add new plugins
// here, next to their backend counterparts in backend/integration/<type>/ and main.go.
import './jira'

export { pluginFor, registeredTypes } from './registry'
