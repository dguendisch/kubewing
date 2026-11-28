package source

import (
	"net/url"
	"path/filepath"
	"slices"

	"github.com/dguendisch/kubewing/internal/config"
)

// SetExecAllowlist replaces the policy for subsequent trust checks. Matches
// never enter the approval store, so removing a rule takes effect on the next
// check. Existing connections keep their snapshot until reconnect.
func (s *TrustStore) SetExecAllowlist(rules []config.ExecTrustRule) {
	var valid []config.ExecTrustRule
	for _, rule := range rules {
		if rule.Validate() != nil {
			continue
		}
		rule.Domains = slices.Clone(rule.Domains)
		rule.ArgsPrefix = slices.Clone(rule.ArgsPrefix)
		valid = append(valid, rule)
	}
	s.mu.Lock()
	s.execAllowlist = valid
	s.mu.Unlock()
}

func (s *TrustStore) allowsExec(r TrustReview, environ []string) bool {
	if r.Command == "" || r.Insecure {
		return false
	}
	server, err := url.Parse(r.Server)
	if err != nil || server.Scheme != "https" || server.User != nil {
		return false
	}
	s.mu.Lock()
	rules := s.execAllowlist // immutable snapshot; replacement doesn't modify it
	s.mu.Unlock()
	for _, rule := range rules {
		if !rule.MatchesHost(server.Hostname()) || (r.TLSName != "" && !rule.MatchesHost(r.TLSName)) {
			continue
		}
		if len(r.Args) < len(rule.ArgsPrefix) || !slices.Equal(r.Args[:len(rule.ArgsPrefix)], rule.ArgsPrefix) {
			continue
		}
		// Resolve against the same launch environment as the kubeconfig, not
		// its exec.env overrides. Never match only the executable's basename.
		command, err := credentialExecutable(rule.Command, environ)
		if err != nil {
			continue
		}
		command, err = filepath.EvalSymlinks(command)
		if err == nil && command == r.Command {
			return true
		}
	}
	return false
}
