package jiraserver

import (
	"context"
	"encoding/base64"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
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

func fakeServer(tls bool, gotAuth, gotPath *string) *httptest.Server {
	h := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		*gotAuth, *gotPath = r.Header.Get("Authorization"), r.URL.Path
		w.Write([]byte(`{"fields":{"summary":"Release vorbereiten","status":{"name":"Done"}}}`))
	})
	if tls {
		return httptest.NewTLSServer(h)
	}
	return httptest.NewServer(h)
}

func TestServerAuth(t *testing.T) {
	var gotAuth, gotPath string
	srv := fakeServer(false, &gotAuth, &gotPath)
	defer srv.Close()
	for cfg, wantAuth := range map[string]string{
		"auth: {type: token, token: pat}":                    "Bearer pat",
		"auth: {type: basic, user: artem, password: geheim}": "Basic " + base64.StdEncoding.EncodeToString([]byte("artem:geheim")),
		"": "",
	} {
		in, err := newFromYAML(t, "type: jira-server\nurl: "+srv.URL+"\n"+cfg+"\nmetadata: {summary: fields.summary, status: fields.status.name}\n")
		if err != nil {
			t.Fatalf("%q: %v", cfg, err)
		}
		item, err := in.Fetch(context.Background(), "BWEBWEBISO-0")
		if err != nil || item.Metadata["status"] != "Done" {
			t.Fatalf("%q: %+v %v", cfg, item, err)
		}
		if gotAuth != wantAuth || gotPath != "/rest/api/2/issue/BWEBWEBISO-0" {
			t.Errorf("%q: auth %q path %q", cfg, gotAuth, gotPath)
		}
	}
}

func TestServerTLS(t *testing.T) {
	var gotAuth, gotPath string
	srv := fakeServer(true, &gotAuth, &gotPath)
	defer srv.Close()
	base := "type: jira-server\nurl: " + srv.URL + "\nauth: {type: token, token: pat}\nmetadata: {summary: fields.summary}\n"

	// Self-signed certificate: rejected by default …
	in, err := newFromYAML(t, base)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := in.Fetch(context.Background(), "ABC-1"); err == nil || !strings.Contains(err.Error(), "certificate") {
		t.Errorf("untrusted certificate accepted: %v", err)
	}
	// … trusted with ca_file …
	caFile := filepath.Join(t.TempDir(), "ca.pem")
	os.WriteFile(caFile, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: srv.Certificate().Raw}), 0o600)
	in, err = newFromYAML(t, base+"ca_file: "+caFile+"\n")
	if err != nil {
		t.Fatal(err)
	}
	if item, err := in.Fetch(context.Background(), "ABC-1"); err != nil || item.Metadata["summary"] != "Release vorbereiten" {
		t.Errorf("with ca_file: %+v %v", item, err)
	}
	// … or with insecure_skip_verify.
	in, _ = newFromYAML(t, base+"insecure_skip_verify: true\n")
	if _, err := in.Fetch(context.Background(), "ABC-1"); err != nil {
		t.Errorf("insecure_skip_verify: %v", err)
	}
}

func TestServerConfigErrors(t *testing.T) {
	notPEM := filepath.Join(t.TempDir(), "x.pem")
	os.WriteFile(notPEM, []byte("hello"), 0o600)
	for cfg, want := range map[string]string{
		"auth: {type: token}":          "token needs a token",
		"auth: {type: basic, user: a}": "user and password",
		"auth: {type: oauth}":          "token or basic",
		"ca_file: /nonexistent.pem":    "ca_file",
		"ca_file: " + notPEM:           "no PEM certificates",
		"api_token: x":                 "api_token",
	} {
		if _, err := newFromYAML(t, "type: jira-server\nurl: https://jira.example.com\n"+cfg+"\n"); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: err = %v, want %q", cfg, err, want)
		}
	}
}
