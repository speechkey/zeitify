// Package integration is Zeitify's plugin system for external systems (Jira, …).
//
// A plugin is a Go package that registers a factory for a type name in its init function:
//
//	func init() { integration.Register("jira", New) }
//
// and is compiled in with a blank import in main.go (`_ "zeitify/integration/jira"`). The YAML
// configuration (see Load) creates named instances of these types and binds projects to them.
// A task of a bound project can then reference an item of that system (e.g. a Jira issue key),
// and the instance fetches key-value metadata for it.
//
// Plugins are compiled in rather than loaded at runtime: Go's plugin package needs cgo and an
// identical toolchain, which the static Docker build can't provide.
package integration

import (
	"context"
	"fmt"
	"sort"
	"sync"

	"gopkg.in/yaml.v3"
)

// Integration is one configured instance of a plugin, e.g. the "jira-baywa" Jira connection.
type Integration interface {
	// ReferenceLabel names a task's reference in the UI, e.g. "Jira issue".
	ReferenceLabel() string
	// NormalizeReference checks and canonicalizes a reference typed by the user
	// (" bwebmk-6775 " → "BWEBMK-6775"), or explains why it is invalid.
	NormalizeReference(ref string) (string, error)
	// Fetch loads the referenced item and returns its metadata, mapped as configured.
	Fetch(ctx context.Context, ref string) (Item, error)
	// URL is the link to the item in the external system ("" if there is none).
	URL(ref string) string
}

// ReferenceInferrer is implemented by integrations that can recognize a reference in free text,
// e.g. the Jira key at the start of a task name ("MYC-111: Attachments" → "MYC-111").
type ReferenceInferrer interface {
	// InferReference returns the canonical reference found in text, or ok=false.
	InferReference(text string) (ref string, ok bool)
}

// InferReference asks an integration to find a reference in text; false if it can't.
func InferReference(in Integration, text string) (string, bool) {
	if inf, ok := in.(ReferenceInferrer); ok {
		return inf.InferReference(text)
	}
	return "", false
}

// Item is what an integration returns for a reference.
type Item struct {
	Metadata map[string]string // configured key → value; missing values are ""
}

// NotFoundError means the external system has no item for the reference.
type NotFoundError struct{ Ref string }

func (e *NotFoundError) Error() string { return fmt.Sprintf("%s not found", e.Ref) }

// Factory creates an instance from its YAML configuration (the instance's mapping node, including
// the "type" key). `name` is the instance name, for error messages.
type Factory func(name string, config *yaml.Node) (Integration, error)

var (
	mu        sync.RWMutex
	factories = map[string]Factory{}
)

// Register makes a plugin type available. It panics on duplicates, like database/sql drivers.
func Register(typ string, f Factory) {
	mu.Lock()
	defer mu.Unlock()
	if _, dup := factories[typ]; dup {
		panic("integration: Register called twice for type " + typ)
	}
	factories[typ] = f
}

// Types lists the registered plugin types.
func Types() []string {
	mu.RLock()
	defer mu.RUnlock()
	out := make([]string, 0, len(factories))
	for t := range factories {
		out = append(out, t)
	}
	sort.Strings(out)
	return out
}

func factory(typ string) (Factory, bool) {
	mu.RLock()
	defer mu.RUnlock()
	f, ok := factories[typ]
	return f, ok
}
