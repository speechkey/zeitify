package jira

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"zeitify/integration"
)

const issueJSON = `{
  "key": "BWEBMK-6775",
  "fields": {
    "summary": "WSDL für Änderung Leitweg ID anpassen",
    "status": {"name": "In Progress", "id": "3"},
    "assignee": {"displayName": "Artem Grebenkin"},
    "components": [{"name": "Backend"}, {"name": "SOAP"}],
    "labels": ["billing", "leitweg"],
    "customfield_10016": 5,
    "priority": null,
    "description": {"type": "doc", "version": 1, "content": [
      {"type": "paragraph", "content": [{"type": "text", "text": "Leitweg ID "}, {"type": "text", "text": "anpassen", "marks": [{"type": "strong"}]}]},
      {"type": "bulletList", "content": [
        {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "WSDL"}]}]},
        {"type": "listItem", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Tests"}]}]}
      ]}
    ]}
  }
}`

func TestFetch(t *testing.T) {
	var gotAuth, gotFields, gotPath string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		gotAuth, gotFields, gotPath = r.Header.Get("Authorization"), r.URL.Query().Get("fields"), r.URL.Path
		switch strings.TrimPrefix(strings.TrimPrefix(r.URL.Path, "/rest/api/2/issue/"), "/rest/api/3/issue/") {
		case "BWEBMK-6775":
			w.Write([]byte(issueJSON))
		case "NOPE-1":
			w.WriteHeader(404)
		case "SECRET-1":
			w.WriteHeader(401)
		default:
			w.WriteHeader(500)
			w.Write([]byte(`{"errorMessages":["boom"]}`))
		}
	}))
	defer srv.Close()

	j, err := New(Options{URL: srv.URL + "/", Authorization: "Bearer x", APIVersion: 3, Metadata: map[string]string{
		"summary": "fields.summary", "status": "fields.status.name", "assignee": "fields.assignee",
		"components": "fields.components.name", "first_component": "fields.components.0.name",
		"labels": "fields.labels", "points": "fields.customfield_10016", "priority": "fields.priority",
		"missing": "fields.nothing.here", "description": "fields.description",
	}})
	if err != nil {
		t.Fatal(err)
	}
	item, err := j.Fetch(context.Background(), "BWEBMK-6775")
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{
		"summary": "WSDL für Änderung Leitweg ID anpassen", "status": "In Progress", "assignee": "Artem Grebenkin",
		"components": "Backend, SOAP", "first_component": "Backend", "labels": "billing, leitweg", "points": "5",
		"priority": "", "missing": "", "description": "Leitweg ID anpassen\nWSDL\nTests",
	}
	for k, v := range want {
		if item.Metadata[k] != v {
			t.Errorf("%s = %q, want %q", k, item.Metadata[k], v)
		}
	}
	if gotAuth != "Bearer x" || gotPath != "/rest/api/3/issue/BWEBMK-6775" {
		t.Errorf("auth %q, path %q", gotAuth, gotPath)
	}
	for _, f := range []string{"summary", "status", "assignee", "components", "description", "nothing"} {
		if !strings.Contains(","+gotFields+",", ","+f+",") {
			t.Errorf("fields param %q lacks %s", gotFields, f)
		}
	}

	var nf *integration.NotFoundError
	if _, err := j.Fetch(context.Background(), "NOPE-1"); !errors.As(err, &nf) {
		t.Errorf("404: %v", err)
	}
	if _, err := j.Fetch(context.Background(), "SECRET-1"); err == nil || !strings.Contains(err.Error(), "credentials") {
		t.Errorf("401: %v", err)
	}
	if _, err := j.Fetch(context.Background(), "OTHER-1"); err == nil || !strings.Contains(err.Error(), "HTTP 500: boom") {
		t.Errorf("500: %v", err)
	}
	if got := j.URL("BWEBMK-6775"); got != srv.URL+"/browse/BWEBMK-6775" {
		t.Errorf("URL = %q", got)
	}

	// A path outside "fields" requests the whole issue; API v2 path.
	j2, _ := New(Options{URL: srv.URL, APIVersion: 2, Metadata: map[string]string{"key": "key"}})
	if item, err := j2.Fetch(context.Background(), "BWEBMK-6775"); err != nil || item.Metadata["key"] != "BWEBMK-6775" || gotFields != "" || gotPath != "/rest/api/2/issue/BWEBMK-6775" {
		t.Errorf("v2 whole issue: %+v %v fields=%q path=%q", item, err, gotFields, gotPath)
	}
}

func TestNormalizeReference(t *testing.T) {
	j, _ := New(Options{URL: "https://x.atlassian.net", APIVersion: 3})
	for in, want := range map[string]string{
		" bwebmk-6775 ": "BWEBMK-6775",
		"INT-6":         "INT-6",
		"https://x.atlassian.net/browse/BWEBWEBISO-327":            "BWEBWEBISO-327",
		"https://x.atlassian.net/browse/ABC-12?focusedCommentId=1": "ABC-12",
	} {
		if got, err := j.NormalizeReference(in); err != nil || got != want {
			t.Errorf("NormalizeReference(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, bad := range []string{"", "ABC", "ABC-0", "123-4", "WEB-ISO", "ABC-12 x"} {
		if _, err := j.NormalizeReference(bad); err == nil {
			t.Errorf("NormalizeReference(%q) accepted", bad)
		}
	}
}

func TestOptionErrors(t *testing.T) {
	for _, c := range []struct {
		o    Options
		want string
	}{
		{Options{URL: "ftp://x", APIVersion: 2}, "url must be"},
		{Options{URL: "", APIVersion: 2}, "url must be"},
		{Options{URL: "http://x", APIVersion: 2, RequireHTTPS: true}, "must use https"},
		{Options{URL: "https://x", APIVersion: 4}, "API version"},
		{Options{URL: "https://x", APIVersion: 2, Timeout: "soon"}, "timeout"},
		{Options{URL: "https://x", APIVersion: 2, Metadata: map[string]string{"a": "fields..summary"}}, "invalid path"},
	} {
		if _, err := New(c.o); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%+v: err = %v, want %q", c.o, err, c.want)
		}
	}
}

func TestInferReference(t *testing.T) {
	j, _ := New(Options{URL: "https://jira.example.com", APIVersion: 2})
	for text, want := range map[string]string{
		"MYC-111: Attachments bei Ticketsystem":     "MYC-111",
		"myc-1042:Attachments":                      "MYC-1042",
		"  BWEBMK-6721 : Anlage neuer KK-Client: x": "BWEBMK-6721",
		"Ad-Hoc":                     "",
		"Meeting: Planning":          "", // text before ":" is not a key
		"Fix MYC-111: something":     "", // the key must be all that comes before ":"
		"WEB-ISO: Änderungsformular": "",
	} {
		got, ok := j.InferReference(text)
		if got != want || ok != (want != "") {
			t.Errorf("InferReference(%q) = %q, %v; want %q", text, got, ok, want)
		}
	}
	var in integration.Integration = j
	if ref, ok := integration.InferReference(in, "INT-6: Daily"); !ok || ref != "INT-6" {
		t.Errorf("via integration.InferReference: %q %v", ref, ok)
	}
}
