// Package jiraserver is the plugin for Jira Server and Data Center (on-premise): tasks reference
// Jira issues by key, and the configured fields are read as task metadata through REST API v2.
//
//	integrations:
//	  jira-intern:
//	    type: jira-server
//	    url: https://jira.example.com
//	    auth:
//	      type: token                         # personal access token (Jira 8.14+) …
//	      token: ${JIRA_INTERN_TOKEN}
//	      # type: basic                       # … or username and password
//	      # user: artem
//	      # password: ${JIRA_INTERN_PASSWORD}
//	    ca_file: /config/company-ca.pem       # optional: trust an internal CA (PEM)
//	    insecure_skip_verify: false           # optional: skip TLS verification (avoid)
//	    label: Jira issue                     # optional
//	    timeout: 15s                          # optional
//	    metadata:
//	      summary: fields.summary
//	      status: fields.status.name
//
// Without auth, issues are read anonymously.
package jiraserver

import (
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"os"

	"gopkg.in/yaml.v3"

	"zeitify/integration"
	"zeitify/integration/jira"
)

func init() { integration.Register("jira-server", New) }

type config struct {
	Type string `yaml:"type"`
	URL  string `yaml:"url"`
	Auth struct {
		Type     string `yaml:"type"`
		Token    string `yaml:"token"`
		User     string `yaml:"user"`
		Password string `yaml:"password"`
	} `yaml:"auth"`
	CAFile             string            `yaml:"ca_file"`
	InsecureSkipVerify bool              `yaml:"insecure_skip_verify"`
	Label              string            `yaml:"label"`
	Timeout            string            `yaml:"timeout"`
	Metadata           map[string]string `yaml:"metadata"`
}

// New creates a Jira Server/Data Center instance from its YAML node.
func New(name string, node *yaml.Node) (integration.Integration, error) {
	var c config
	if err := jira.DecodeStrict(node, &c); err != nil {
		return nil, err
	}
	var authorization string
	switch c.Auth.Type {
	case "token":
		if c.Auth.Token == "" {
			return nil, errors.New("auth: token needs a token")
		}
		authorization = "Bearer " + c.Auth.Token
	case "basic":
		if c.Auth.User == "" || c.Auth.Password == "" {
			return nil, errors.New("auth: basic needs user and password")
		}
		authorization = jira.BasicAuth(c.Auth.User, c.Auth.Password)
	case "":
		// Anonymous access.
	default:
		return nil, fmt.Errorf("auth.type must be token or basic, got %q", c.Auth.Type)
	}

	var tlsConfig *tls.Config
	if c.CAFile != "" || c.InsecureSkipVerify {
		tlsConfig = &tls.Config{InsecureSkipVerify: c.InsecureSkipVerify}
	}
	if c.CAFile != "" {
		pem, err := os.ReadFile(c.CAFile)
		if err != nil {
			return nil, fmt.Errorf("ca_file: %w", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("ca_file: no PEM certificates in %s", c.CAFile)
		}
		tlsConfig.RootCAs = pool
	}

	return jira.New(jira.Options{
		URL:           c.URL,
		Authorization: authorization,
		APIVersion:    2,
		Label:         c.Label,
		Timeout:       c.Timeout,
		Metadata:      c.Metadata,
		TLS:           tlsConfig,
	})
}
