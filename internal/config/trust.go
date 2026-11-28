package config

import (
	"fmt"
	"net/netip"
	"path/filepath"
	"strings"
)

// KubeconfigTrust configures exceptions to the kubeconfig review. Empty by default.
type KubeconfigTrust struct {
	ExecAllowlist []ExecTrustRule `json:"execAllowlist"`
}

// ExecTrustRule approves an executable for API server hosts. ArgsPrefix, when
// set, restricts its first arguments (e.g. kubectl's gardenlogin subcommand).
// Absolute command paths may use * within any path component.
// Matching rules approve the entire selected config, including CA changes.
type ExecTrustRule struct {
	Command    string   `json:"command"`
	ArgsPrefix []string `json:"argsPrefix,omitempty"`
	Domains    []string `json:"domains"`
}

func (r ExecTrustRule) Validate() error {
	if r.Command == "" || strings.ContainsAny(r.Command, "\x00\r\n\t?[]") ||
		(!filepath.IsAbs(r.Command) && (strings.ContainsAny(r.Command, "/\\* ") || r.Command == "." || r.Command == "..")) {
		return fmt.Errorf("command must be an executable name or an absolute path with optional * wildcards")
	}
	if strings.Contains(r.Command, "*") && strings.Contains(r.Command, "\\") {
		return fmt.Errorf("command path patterns must not contain backslashes")
	}
	if len(r.Domains) == 0 {
		return fmt.Errorf("domains must contain at least one host or *.domain pattern")
	}
	for _, domain := range r.Domains {
		host, wildcard := strings.CutPrefix(domain, "*.")
		if !validTrustHost(host) || (wildcard && isIPAddress(normalizeTrustHost(host))) {
			return fmt.Errorf("domain %q must be a host or *.domain pattern, without a scheme, port or path", domain)
		}
	}
	for _, arg := range r.ArgsPrefix {
		if strings.ContainsRune(arg, '\x00') {
			return fmt.Errorf("argsPrefix must not contain NUL characters")
		}
	}
	return nil
}

// MatchesHost compares whole DNS labels, never URL text. A leading *. matches
// one or more labels, not the base domain. Exact IP literals are supported too.
func (r ExecTrustRule) MatchesHost(host string) bool {
	if !validTrustHost(host) {
		return false
	}
	host = normalizeTrustHost(host)
	for _, domain := range r.Domains {
		base, wildcard := strings.CutPrefix(domain, "*.")
		base = normalizeTrustHost(base)
		if wildcard {
			if !isIPAddress(host) && strings.HasSuffix(host, "."+base) {
				return true
			}
		} else if host == base {
			return true
		}
	}
	return false
}

func normalizeTrustHost(host string) string {
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.String()
	}
	return strings.ToLower(strings.TrimSuffix(host, "."))
}

func isIPAddress(host string) bool {
	_, err := netip.ParseAddr(host)
	return err == nil
}

func validTrustHost(host string) bool {
	if ip, err := netip.ParseAddr(host); err == nil {
		return ip.Zone() == ""
	}
	host = strings.TrimSuffix(host, ".")
	if len(host) == 0 || len(host) > 253 {
		return false
	}
	for _, label := range strings.Split(host, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, ch := range label {
			if !(ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z' || ch >= '0' && ch <= '9' || ch == '-') {
				return false
			}
		}
	}
	return true
}
