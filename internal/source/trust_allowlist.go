package source

import (
	"net/url"
	"path/filepath"
	"slices"
	"strings"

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
	// A rule pins the executable and the destination. Settings that change
	// what the program runs (environment overrides such as PATH or DYLD_*) or
	// where traffic and credentials go (a proxy; local token, client key or
	// certificate files, whose contents are sent) are outside what it pins and
	// always need review. A CA, embedded or as a file, only selects whom to
	// trust at the pinned destination and may rotate.
	if r.Command == "" || r.Insecure || len(r.Env) > 0 || r.Proxy != "" {
		return false
	}
	if slices.ContainsFunc(r.Files, func(f TrustFileRef) bool { return f.Kind != "certificate-authority" }) {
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
		if strings.Contains(rule.Command, "*") {
			// Inspection already resolved and pinned the executable. Match its
			// whole path; * never crosses a directory separator.
			if match, err := filepath.Match(rule.Command, r.Command); err == nil && match {
				return true
			}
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
