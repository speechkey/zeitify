package jiracloud

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"gopkg.in/yaml.v3"

	"zeitify/integration"
)

func newFromYAML(t *testing.T, cfg string) (integration.Integration, error) {
	t.Helper()
	var node yaml.Node
	if err := yaml.Unmarshal([]byte(cfg), &node); err != nil {
		t.Fatal(err)
	}
	return New("test", node.Content[0])
}

func TestCloud(t *testing.T) {
	var gotAuth, gotPath string
	srv := httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotPath = r.Header.Get("Authorization"), r.URL.Path
		w.Write([]byte(`{"fields":{"summary":"Kafka Zertifikate","description":{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"rotate certs"}]}]}}}`))
	}))
	defer srv.Close()
	// Cloud has no TLS settings (public certificates); trust the test server through the default
	// transport, which the client clones when it is created.
	def := http.DefaultTransport.(*http.Transport)
	saved := def.TLSClientConfig
	def.TLSClientConfig = srv.Client().Transport.(*http.Transport).TLSClientConfig
	defer func() { def.TLSClientConfig = saved }()

	in, err := newFromYAML(t, "type: jira-cloud\nurl: "+srv.URL+"\nemail: me@example.com\napi_token: tok\nmetadata: {summary: fields.summary, description: fields.description}\n")
	if err != nil {
		t.Fatal(err)
	}
	item, err := in.Fetch(context.Background(), "BWEBDO-1459")
	if err != nil {
		t.Fatal(err)
	}
	if item.Metadata["summary"] != "Kafka Zertifikate" || item.Metadata["description"] != "rotate certs" {
		t.Errorf("metadata = %v", item.Metadata)
	}
	if gotAuth != "Basic "+base64.StdEncoding.EncodeToString([]byte("me@example.com:tok")) || gotPath != "/rest/api/3/issue/BWEBDO-1459" {
		t.Errorf("auth %q path %q", gotAuth, gotPath)
	}
	if in.ReferenceLabel() != "Jira issue" {
		t.Errorf("label = %q", in.ReferenceLabel())
	}
}

func TestCloudConfigErrors(t *testing.T) {
	for cfg, want := range map[string]string{
		"type: jira-cloud\nurl: https://x.atlassian.net\napi_token: t\n":                     "email and api_token",
		"type: jira-cloud\nurl: https://x.atlassian.net\nemail: e\n":                         "email and api_token",
		"type: jira-cloud\nurl: http://x.atlassian.net\nemail: e\napi_token: t\n":            "https",
		"type: jira-cloud\nurl: https://x.atlassian.net\nemail: e\napi_token: t\nauth: {}\n": "auth",
	} {
		if _, err := newFromYAML(t, cfg); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: err = %v, want %q", cfg, err, want)
		}
	}
}
