// Package jira is the Jira client shared by the Jira plugins (integration/jiracloud and
// integration/jiraserver). It reads issues by key and maps their fields to task metadata;
// nothing is written to Jira. It registers no plugin type itself.
//
// Metadata paths are dot-separated keys into the issue as returned by
// GET /rest/api/{2|3}/issue/{key}; a numeric segment indexes a list, any other segment on a list
// applies to every element. Objects without a path to a scalar resolve to their name,
// displayName, value or key; rich text in Atlassian Document Format (API v3) becomes plain text.
package jira

import (
	"bytes"
	"context"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"

	"gopkg.in/yaml.v3"

	"zeitify/integration"
)

// Options configure a Jira client; the plugins fill them from their YAML settings.
type Options struct {
	URL           string            // base URL of the Jira site
	RequireHTTPS  bool              // reject http:// URLs
	Authorization string            // Authorization header value ("" = anonymous)
	APIVersion    int               // REST API version: 2 (Server/Data Center) or 3 (Cloud)
	Label         string            // how the reference is called in the UI ("" = "Jira issue")
	Timeout       string            // request timeout ("" = 15s)
	Metadata      map[string]string // task metadata key → path in the issue JSON
	TLS           *tls.Config       // nil = system defaults
}

// Jira is a configured Jira client; it implements integration.Integration.
type Jira struct {
	base       string // without trailing slash
	auth       string
	apiVersion int
	label      string
	metadata   map[string][]string // key → path segments
	fields     []string            // top-level issue fields to request (nil = all)
	client     *http.Client
}

var keyRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]+-[1-9][0-9]*$`)

// DecodeStrict decodes a plugin's YAML node, rejecting unknown keys so that typos in the
// configuration fail at startup instead of being ignored.
func DecodeStrict(node *yaml.Node, out any) error {
	raw, err := yaml.Marshal(node)
	if err != nil {
		return err
	}
	dec := yaml.NewDecoder(bytes.NewReader(raw))
	dec.KnownFields(true)
	return dec.Decode(out)
}

// BasicAuth builds a Basic Authorization header value.
func BasicAuth(user, secret string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(user+":"+secret))
}

// New validates the options and creates a client.
func New(o Options) (*Jira, error) {
	u, err := url.Parse(strings.TrimSpace(o.URL))
	switch {
	case err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https"):
		return nil, fmt.Errorf("url must be the http(s) address of the Jira site, got %q", o.URL)
	case o.RequireHTTPS && u.Scheme != "https":
		return nil, fmt.Errorf("url must use https, got %q", o.URL)
	}
	if o.APIVersion != 2 && o.APIVersion != 3 {
		return nil, fmt.Errorf("unsupported Jira REST API version %d", o.APIVersion)
	}
	j := &Jira{
		base:       strings.TrimRight(u.String(), "/"),
		auth:       o.Authorization,
		apiVersion: o.APIVersion,
		label:      o.Label,
		metadata:   map[string][]string{},
	}
	if j.label == "" {
		j.label = "Jira issue"
	}

	timeout := 15 * time.Second
	if o.Timeout != "" {
		if timeout, err = time.ParseDuration(o.Timeout); err != nil || timeout <= 0 {
			return nil, fmt.Errorf("timeout: %q is not a duration like 15s", o.Timeout)
		}
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	if o.TLS != nil {
		transport.TLSClientConfig = o.TLS
	}
	j.client = &http.Client{Timeout: timeout, Transport: transport}

	// Request only the issue fields the mapping uses, unless a path reaches outside "fields".
	restrict := true
	seen := map[string]bool{}
	for key, path := range o.Metadata {
		segments := strings.Split(strings.TrimSpace(path), ".")
		for _, s := range segments {
			if s == "" {
				return nil, fmt.Errorf("metadata.%s: invalid path %q", key, path)
			}
		}
		j.metadata[key] = segments
		if segments[0] != "fields" || len(segments) < 2 {
			restrict = false
		} else if !seen[segments[1]] {
			seen[segments[1]] = true
			j.fields = append(j.fields, segments[1])
		}
	}
	if !restrict {
		j.fields = nil
	}
	return j, nil
}

func (j *Jira) ReferenceLabel() string { return j.label }

// NormalizeReference accepts an issue key ("bwebmk-6775") or a browse link
// ("https://jira.example.com/browse/BWEBMK-6775") and returns the key.
func (j *Jira) NormalizeReference(ref string) (string, error) {
	ref = strings.TrimSpace(ref)
	if i := strings.LastIndex(ref, "/browse/"); i >= 0 {
		ref = ref[i+len("/browse/"):]
		if k := strings.IndexAny(ref, "?#/"); k >= 0 {
			ref = ref[:k]
		}
	}
	key := strings.ToUpper(ref)
	if !keyRe.MatchString(key) {
		return "", fmt.Errorf("%q is not a Jira issue key like ABC-123", ref)
	}
	return key, nil
}

// InferReference reads an issue key at the start of a task name: everything before the first
// ":" is the key, if it is a valid one ("myc-111: Attachments" → "MYC-111").
func (j *Jira) InferReference(text string) (string, bool) {
	prefix, _, found := strings.Cut(text, ":")
	if !found {
		return "", false
	}
	key, err := j.NormalizeReference(prefix)
	return key, err == nil
}

func (j *Jira) URL(ref string) string { return j.base + "/browse/" + url.PathEscape(ref) }

func (j *Jira) Fetch(ctx context.Context, ref string) (integration.Item, error) {
	endpoint := fmt.Sprintf("%s/rest/api/%d/issue/%s", j.base, j.apiVersion, url.PathEscape(ref))
	if len(j.fields) > 0 {
		endpoint += "?fields=" + url.QueryEscape(strings.Join(j.fields, ","))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return integration.Item{}, err
	}
	req.Header.Set("Accept", "application/json")
	if j.auth != "" {
		req.Header.Set("Authorization", j.auth)
	}
	res, err := j.client.Do(req)
	if err != nil {
		return integration.Item{}, fmt.Errorf("Jira at %s is not reachable: %w", j.base, err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 8<<20))
	if err != nil {
		return integration.Item{}, err
	}
	switch {
	case res.StatusCode == http.StatusNotFound:
		return integration.Item{}, &integration.NotFoundError{Ref: ref}
	case res.StatusCode == http.StatusUnauthorized || res.StatusCode == http.StatusForbidden:
		return integration.Item{}, fmt.Errorf("Jira rejected the credentials (HTTP %d); check the config", res.StatusCode)
	case res.StatusCode != http.StatusOK:
		return integration.Item{}, fmt.Errorf("Jira returned HTTP %d%s", res.StatusCode, jiraMessage(body))
	}

	var issue any
	if err := json.Unmarshal(body, &issue); err != nil {
		return integration.Item{}, fmt.Errorf("unexpected response from Jira: %w", err)
	}
	item := integration.Item{Metadata: map[string]string{}}
	for key, path := range j.metadata {
		item.Metadata[key] = text(lookup(issue, path))
	}
	return item, nil
}

// jiraMessage extracts Jira's error messages ({"errorMessages": [...]}) for error reports.
func jiraMessage(body []byte) string {
	var e struct {
		ErrorMessages []string `json:"errorMessages"`
	}
	if json.Unmarshal(body, &e) == nil && len(e.ErrorMessages) > 0 {
		return ": " + strings.Join(e.ErrorMessages, "; ")
	}
	return ""
}

// lookup follows path segments through decoded JSON; on lists, a numeric segment indexes and any
// other segment maps over the elements.
func lookup(v any, path []string) any {
	if len(path) == 0 {
		return v
	}
	switch x := v.(type) {
	case map[string]any:
		return lookup(x[path[0]], path[1:])
	case []any:
		if i, err := strconv.Atoi(path[0]); err == nil {
			if i < 0 || i >= len(x) {
				return nil
			}
			return lookup(x[i], path[1:])
		}
		out := make([]any, 0, len(x))
		for _, el := range x {
			out = append(out, lookup(el, path))
		}
		return out
	}
	return nil
}

// text turns a JSON value into metadata text: lists are joined with ", ", rich text (ADF) becomes
// plain text, objects show their name/displayName/value/key, other objects compact JSON.
func text(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	case bool:
		return strconv.FormatBool(x)
	case []any:
		parts := make([]string, 0, len(x))
		for _, el := range x {
			if s := text(el); s != "" {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, ", ")
	case map[string]any:
		if x["type"] == "doc" {
			var b strings.Builder
			adfText(x, &b)
			return strings.TrimSpace(b.String())
		}
		for _, k := range []string{"name", "displayName", "value", "key"} {
			if s, ok := x[k].(string); ok {
				return s
			}
		}
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// adfBlocks are Atlassian Document Format nodes that end a line.
var adfBlocks = map[string]bool{"paragraph": true, "heading": true, "listItem": true, "codeBlock": true, "blockquote": true, "rule": true}

// adfText writes the text of an Atlassian Document Format node (Jira Cloud rich text).
func adfText(v any, b *strings.Builder) {
	node, ok := v.(map[string]any)
	if !ok {
		return
	}
	if s, ok := node["text"].(string); ok {
		b.WriteString(s)
	}
	if node["type"] == "hardBreak" {
		b.WriteString("\n")
	}
	children, _ := node["content"].([]any)
	for _, child := range children {
		adfText(child, b)
		// End blocks with one line break (nested blocks, e.g. a paragraph in a list item, share it).
		if c, ok := child.(map[string]any); ok && adfBlocks[fmt.Sprint(c["type"])] && !strings.HasSuffix(b.String(), "\n") {
			b.WriteString("\n")
		}
	}
}
