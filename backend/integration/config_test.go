package integration

import (
	"context"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"
)

type fake struct{ setting string }

func (f *fake) ReferenceLabel() string                        { return "Fake item" }
func (f *fake) NormalizeReference(ref string) (string, error) { return strings.ToUpper(ref), nil }
func (f *fake) Fetch(ctx context.Context, ref string) (Item, error) {
	return Item{Metadata: map[string]string{"setting": f.setting}}, nil
}
func (f *fake) URL(ref string) string { return "" }

func init() {
	Register("fake", func(name string, node *yaml.Node) (Integration, error) {
		var c struct {
			Setting string `yaml:"setting"`
		}
		if err := node.Decode(&c); err != nil {
			return nil, err
		}
		return &fake{setting: c.Setting}, nil
	})
}

func env(vars map[string]string) func(string) (string, bool) {
	return func(k string) (string, bool) { v, ok := vars[k]; return v, ok }
}

func TestParse(t *testing.T) {
	m, err := Parse([]byte(`
# Comments are not expanded: ${NOT_SET} here is fine.
integrations:
  # second: {type: fake, setting: "${ALSO_NOT_SET}"}
  one: {type: fake, setting: "${SECRET}"}
  two: {type: fake, setting: plain}
projects:
  - project: Website Relaunch
    integration: one
  - project_id: 7
    integration: two
  - project: Other
    integration: two
`), env(map[string]string{"SECRET": "s3cret"}))
	if err != nil {
		t.Fatal(err)
	}
	if in := m.ForProject(1, "website relaunch "); in == nil || in.Name != "one" || in.Type != "fake" {
		t.Fatalf("by name: %+v", in)
	}
	item, _ := m.ForProject(1, "Website Relaunch").Fetch(context.Background(), "x")
	if item.Metadata["setting"] != "s3cret" {
		t.Errorf("env not expanded: %v", item.Metadata)
	}
	// An id binding wins over a name binding.
	if in := m.ForProject(7, "Website Relaunch"); in == nil || in.Name != "two" {
		t.Errorf("by id: %+v", in)
	}
	if m.ForProject(99, "Unbound") != nil {
		t.Error("unbound project has an integration")
	}
	if len(m.Instances()) != 2 || len(m.Bindings()) != 3 {
		t.Errorf("instances %d, bindings %d", len(m.Instances()), len(m.Bindings()))
	}
}

func TestParseErrors(t *testing.T) {
	for cfg, want := range map[string]string{
		"integrations: {a: {type: nope}}":                                                          `unknown type "nope"`,
		"integrations: {a: {type: fake, setting: \"${MISSING}\"}}":                                 "MISSING",
		"integrations: {a: {type: fake}}\nprojects: [{project: X, integration: b}]":                `unknown integration "b"`,
		"integrations: {a: {type: fake}}\nprojects: [{integration: a}]":                            "either project",
		"integrations: {a: {type: fake}}\nprojects: [{project: X, project_id: 1, integration: a}]": "either project",
		"integrations: [": "yaml",
	} {
		if _, err := Parse([]byte(cfg), env(nil)); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: err = %v, want %q", cfg, err, want)
		}
	}
}

func TestLoadMissingFile(t *testing.T) {
	if m, err := Load("/nonexistent/zeitify.yaml", true); err != nil || len(m.Instances()) != 0 {
		t.Fatalf("optional missing file: %v", err)
	}
	if _, err := Load("/nonexistent/zeitify.yaml", false); err == nil {
		t.Fatal("required missing file accepted")
	}
}

func TestParseEmpty(t *testing.T) {
	for _, cfg := range []string{"", "# only a comment\n"} {
		if m, err := Parse([]byte(cfg), env(nil)); err != nil || len(m.Instances()) != 0 {
			t.Errorf("%q: %v", cfg, err)
		}
	}
}

func TestEnvOverrides(t *testing.T) {
	file := []byte(`
integrations:
  my-fake:
    type: fake
    setting: from-file
projects:
  - project: Freelance
    integration: my-fake
`)
	m, err := ParseWithOverrides(file, env(nil), []string{
		"PATH=/bin", // not ours
		"ZEITIFY__INTEGRATIONS__MY_FAKE__SETTING=env", // existing key, "_" matches "-"
		"ZEITIFY__INTEGRATIONS__OTHER__TYPE=fake",     // new instance
		"ZEITIFY__INTEGRATIONS__OTHER__SETTING=a=b",   // "=" in the value
		"ZEITIFY__PROJECTS__1__PROJECT_ID=7",          // appended list item, number decodes
		"ZEITIFY__PROJECTS__1__INTEGRATION=other",
	})
	if err != nil {
		t.Fatal(err)
	}
	setting := func(in *Instance) string {
		item, _ := in.Fetch(context.Background(), "x")
		return item.Metadata["setting"]
	}
	if in := m.ForProject(0, "freelance"); in == nil || in.Name != "my-fake" || setting(in) != "env" {
		t.Fatalf("existing value not overridden: %+v", in)
	}
	if in := m.ForProject(7, ""); in == nil || in.Name != "other" || setting(in) != "a=b" {
		t.Fatalf("new instance/binding missing: %+v", in)
	}
	if got := strings.Join(m.Overrides(), ","); strings.Contains(got, "PATH") || len(m.Overrides()) != 5 {
		t.Fatalf("overrides = %s", got)
	}

	// Without a file, the environment alone configures integrations.
	m, err = ParseWithOverrides(nil, env(nil), []string{
		"ZEITIFY__INTEGRATIONS__SOLO__TYPE=fake",
		"ZEITIFY__PROJECTS__0__PROJECT=Freelance",
		"ZEITIFY__PROJECTS__0__INTEGRATION=solo",
	})
	if err != nil || m.ForProject(0, "Freelance") == nil {
		t.Fatalf("env-only config: %v", err)
	}

	for name, want := range map[string]string{
		"ZEITIFY__INTEGRATIONS=x":                    "is a section",
		"ZEITIFY__PROJECTS__5__PROJECT=x":            "out of range",
		"ZEITIFY__PROJECTS__FIRST=x":                 "needs a number",
		"ZEITIFY__INTEGRATIONS__MY_FAKE__TYPE__X=y":  "below a plain value",
		"ZEITIFY__INTEGRATIONS___MY_FAKE__SETTING=x": "exactly two underscores",
		"ZEITIFY__INTEGRATIONS__MY_FAKE__TYPO=x":     "", // accepted here; strict plugins reject unknown keys
	} {
		_, err := ParseWithOverrides(file, env(nil), []string{name})
		if want == "" {
			continue
		}
		if err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%s: err = %v, want %q", name, err, want)
		}
	}
}
