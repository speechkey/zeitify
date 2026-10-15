package integration

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Config file format (zeitify.yaml):
//
//	integrations:
//	  jira-baywa:              # instance name
//	    type: jira             # registered plugin type
//	    ...                    # plugin settings (see the plugin's package)
//	projects:
//	  - project: Freelance     # project name (case-insensitive) …
//	    integration: jira-baywa
//	  - project_id: 7          # … or id
//	    integration: jira-baywa
//
// ${VAR} in a value is replaced by the environment variable VAR, so secrets can stay out of the
// file. An unset variable is an error; comments are not expanded.
//
// Environment variables named ZEITIFY__<path> override single values or add new ones, with or
// without a file: the path's segments are separated by "__", keys match case-insensitively with
// "_" standing for "-", and a number indexes a list (the next free index appends):
//
//	ZEITIFY__INTEGRATIONS__JIRA_BAYWA__URL=https://baywa.atlassian.net
//	ZEITIFY__PROJECTS__0__PROJECT=Freelance
type fileConfig struct {
	Integrations map[string]yaml.Node `yaml:"integrations"`
	Projects     []Binding            `yaml:"projects"`
}

// Binding connects a project to an integration instance.
type Binding struct {
	Project     string `yaml:"project" json:"project,omitempty"`
	ProjectID   int64  `yaml:"project_id" json:"project_id,omitempty"`
	Integration string `yaml:"integration" json:"integration"`
}

// Instance is a configured integration with its name and plugin type.
type Instance struct {
	Name string
	Type string
	Integration
}

// Manager holds the configured instances and project bindings.
type Manager struct {
	instances map[string]*Instance
	bindings  []Binding
	overrides []string // names of the applied ZEITIFY__ variables
}

// Empty is a manager without integrations (no config file).
func Empty() *Manager { return &Manager{instances: map[string]*Instance{}} }

var envRef = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}`)

// expandEnv replaces ${VAR} in the scalar values of a parsed YAML tree (not in keys or comments)
// with the environment variable's value; unset variables are errors.
func expandEnv(root *yaml.Node, lookup func(string) (string, bool)) error {
	var missing []string
	var walk func(n *yaml.Node)
	walk = func(n *yaml.Node) {
		if n.Kind == yaml.ScalarNode {
			n.Value = envRef.ReplaceAllStringFunc(n.Value, func(m string) string {
				name := envRef.FindStringSubmatch(m)[1]
				v, ok := lookup(name)
				if !ok {
					missing = append(missing, name)
				}
				return v
			})
			return
		}
		for i, child := range n.Content {
			if n.Kind == yaml.MappingNode && i%2 == 0 {
				continue // keys
			}
			walk(child)
		}
	}
	walk(root)
	if len(missing) > 0 {
		return fmt.Errorf("environment variables not set: %s", strings.Join(missing, ", "))
	}
	return nil
}

// EnvPrefix starts the environment variables that override configuration values.
const EnvPrefix = "ZEITIFY__"

// Load reads the YAML config and applies ZEITIFY__ overrides from the environment. A missing file
// is not an error when `optional` is true.
func Load(path string, optional bool) (*Manager, error) {
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) && optional {
		data, err = nil, nil
	}
	if err != nil {
		return nil, err
	}
	m, err := ParseWithOverrides(data, os.LookupEnv, os.Environ())
	if err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	return m, nil
}

// Parse builds a manager from YAML (exposed for tests).
func Parse(data []byte, lookup func(string) (string, bool)) (*Manager, error) {
	return ParseWithOverrides(data, lookup, nil)
}

// ParseWithOverrides builds a manager from YAML and the ZEITIFY__ variables in environ
// ("NAME=value" pairs, as os.Environ returns them).
func ParseWithOverrides(data []byte, lookup func(string) (string, bool), environ []string) (*Manager, error) {
	var root yaml.Node
	if err := yaml.Unmarshal(data, &root); err != nil {
		return nil, err
	}
	if err := expandEnv(&root, lookup); err != nil {
		return nil, err
	}
	overrides, err := applyOverrides(&root, environ)
	if err != nil {
		return nil, err
	}
	var fc fileConfig
	if len(root.Content) > 0 { // empty file: no integrations
		if err := root.Decode(&fc); err != nil {
			return nil, err
		}
	}
	m := Empty()
	m.overrides = overrides
	names := make([]string, 0, len(fc.Integrations))
	for name := range fc.Integrations {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		node := fc.Integrations[name]
		var head struct {
			Type string `yaml:"type"`
		}
		if err := node.Decode(&head); err != nil {
			return nil, fmt.Errorf("integration %q: %w", name, err)
		}
		f, ok := factory(head.Type)
		if !ok {
			return nil, fmt.Errorf("integration %q: unknown type %q (available: %s)", name, head.Type, strings.Join(Types(), ", "))
		}
		in, err := f(name, &node)
		if err != nil {
			return nil, fmt.Errorf("integration %q: %w", name, err)
		}
		m.instances[name] = &Instance{Name: name, Type: head.Type, Integration: in}
	}
	for i, b := range fc.Projects {
		if (b.Project == "") == (b.ProjectID == 0) {
			return nil, fmt.Errorf("projects[%d]: set either project (name) or project_id", i)
		}
		if _, ok := m.instances[b.Integration]; !ok {
			return nil, fmt.Errorf("projects[%d]: unknown integration %q", i, b.Integration)
		}
		m.bindings = append(m.bindings, b)
	}
	return m, nil
}

// ForProject returns the integration bound to a project, or nil. Id bindings win over names.
func (m *Manager) ForProject(id int64, name string) *Instance {
	for _, b := range m.bindings {
		if b.ProjectID != 0 && b.ProjectID == id {
			return m.instances[b.Integration]
		}
	}
	for _, b := range m.bindings {
		if b.Project != "" && strings.EqualFold(strings.TrimSpace(b.Project), strings.TrimSpace(name)) {
			return m.instances[b.Integration]
		}
	}
	return nil
}

// Instances lists the configured instances by name.
func (m *Manager) Instances() []*Instance {
	out := make([]*Instance, 0, len(m.instances))
	for _, in := range m.instances {
		out = append(out, in)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

// Bindings lists the project bindings as configured.
func (m *Manager) Bindings() []Binding { return m.bindings }

// Overrides lists the names (not the values, which may be secrets) of the applied ZEITIFY__
// environment variables.
func (m *Manager) Overrides() []string { return m.overrides }

// applyOverrides sets the values of the ZEITIFY__ variables in the YAML tree, creating missing
// keys and list items, and returns the names of the variables it applied (sorted). Values are
// plain scalars, so "true" or "15" decode as bool or number where a setting expects one.
func applyOverrides(root *yaml.Node, environ []string) ([]string, error) {
	var names []string
	values := map[string]string{}
	for _, kv := range environ {
		name, value, _ := strings.Cut(kv, "=")
		if strings.HasPrefix(name, EnvPrefix) {
			names = append(names, name)
			values[name] = value
		}
	}
	if len(names) == 0 {
		return nil, nil
	}
	sort.Strings(names) // deterministic, and PROJECTS__0__… comes before PROJECTS__1__…
	if root.Kind == 0 { // empty or missing file
		root.Kind = yaml.DocumentNode
	}
	if len(root.Content) == 0 {
		root.Content = []*yaml.Node{{Kind: yaml.MappingNode, Tag: "!!map"}}
	}
	for _, name := range names {
		path := strings.Split(strings.TrimPrefix(name, EnvPrefix), "__")
		if err := setPath(root.Content[0], path, values[name]); err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
	}
	return names, nil
}

// normKey compares keys of the YAML file with environment variable segments: "jira-baywa" and
// "JIRA_BAYWA" are the same key.
func normKey(s string) string { return strings.ReplaceAll(strings.ToLower(s), "-", "_") }

func setPath(node *yaml.Node, path []string, value string) error {
	seg := path[0]
	if seg == "" || strings.HasPrefix(seg, "_") || strings.HasSuffix(seg, "_") {
		return fmt.Errorf("bad path segment %q: separate segments with exactly two underscores", seg)
	}
	last := len(path) == 1
	// newChild is what a missing key or list item becomes: the value, or a section for the rest
	// of the path (a list when the next segment is a number).
	newChild := func() *yaml.Node {
		if last {
			return &yaml.Node{Kind: yaml.ScalarNode, Value: value}
		}
		if _, err := strconv.Atoi(path[1]); err == nil {
			return &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
		}
		return &yaml.Node{Kind: yaml.MappingNode, Tag: "!!map"}
	}
	var child *yaml.Node
	switch node.Kind {
	case yaml.MappingNode:
		for i := 0; i < len(node.Content); i += 2 {
			if normKey(node.Content[i].Value) == normKey(seg) {
				child = node.Content[i+1]
				break
			}
		}
		if child == nil {
			child = newChild()
			node.Content = append(node.Content, &yaml.Node{Kind: yaml.ScalarNode, Value: strings.ToLower(seg)}, child)
		}
	case yaml.SequenceNode:
		i, err := strconv.Atoi(seg)
		switch {
		case err != nil:
			return fmt.Errorf("%q: a list needs a number here", seg)
		case i == len(node.Content):
			child = newChild()
			node.Content = append(node.Content, child)
		case i < 0 || i > len(node.Content):
			return fmt.Errorf("list index %d out of range (the list has %d items; the next one is %d)", i, len(node.Content), len(node.Content))
		default:
			child = node.Content[i]
		}
	default:
		return fmt.Errorf("%q: cannot set a key below a plain value", seg)
	}
	if last {
		if child.Kind != yaml.ScalarNode {
			return fmt.Errorf("%q is a section; set its keys instead", seg)
		}
		*child = yaml.Node{Kind: yaml.ScalarNode, Value: value}
		return nil
	}
	return setPath(child, path[1:], value)
}
