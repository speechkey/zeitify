// Package jiracloud is the plugin for Jira Cloud (*.atlassian.net): tasks reference Jira issues
// by key, and the configured fields are read as task metadata through REST API v3. Rich-text
// fields (Atlassian Document Format) are converted to plain text.
//
//	integrations:
//	  jira-baywa:
//	    type: jira-cloud
//	    url: https://baywa.atlassian.net
//	    email: you@example.com                # Atlassian account
//	    api_token: ${JIRA_BAYWA_TOKEN}        # https://id.atlassian.com/manage-profile/security/api-tokens
//	    label: Jira issue                     # optional
//	    timeout: 15s                          # optional
//	    metadata:
//	      summary: fields.summary
//	      status: fields.status.name
package jiracloud

import (
	"errors"

	"gopkg.in/yaml.v3"

	"zeitify/integration"
	"zeitify/integration/jira"
)

func init() { integration.Register("jira-cloud", New) }

type config struct {
	Type     string            `yaml:"type"`
	URL      string            `yaml:"url"`
	Email    string            `yaml:"email"`
	APIToken string            `yaml:"api_token"`
	Label    string            `yaml:"label"`
	Timeout  string            `yaml:"timeout"`
	Metadata map[string]string `yaml:"metadata"`
}

// New creates a Jira Cloud instance from its YAML node.
func New(name string, node *yaml.Node) (integration.Integration, error) {
	var c config
	if err := jira.DecodeStrict(node, &c); err != nil {
		return nil, err
	}
	if c.Email == "" || c.APIToken == "" {
		return nil, errors.New("jira-cloud needs email and api_token")
	}
	return jira.New(jira.Options{
		URL:           c.URL,
		RequireHTTPS:  true,
		Authorization: jira.BasicAuth(c.Email, c.APIToken),
		APIVersion:    3,
		Label:         c.Label,
		Timeout:       c.Timeout,
		Metadata:      c.Metadata,
	})
}
