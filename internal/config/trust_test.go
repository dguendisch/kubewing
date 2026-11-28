package config

import (
	"strings"
	"testing"

	"github.com/google/go-cmp/cmp"
)

func TestExecTrustDomains(t *testing.T) {
	for _, tt := range []struct {
		domain, host string
		want         bool
	}{
		{"example.com", "example.com", true},
		{"Example.COM.", "EXAMPLE.com.", true},
		{"example.com", "api.example.com", false},
		{"*.example.com", "example.com", false},
		{"*.example.com", "api.example.com", true},
		{"*.EXAMPLE.com.", "api.dev.example.COM.", true},
		{"*.example.com", "notexample.com", false},
		{"*.example.com", "api.example.com.evil.test", false},
		{"*.example.com", "evil.test/api.example.com", false},
		{"*.example.com", "evil.test@api.example.com", false},
		{"*.example.com", ".example.com", false},
		{"*.example.com", "api..example.com", false},
		{"*.example.com", "api.example.com..", false},
		{"*.example.com", "api.example.com:443", false},
		{"*.example.com", "api。example.com", false},
		{"127.0.0.1", "127.0.0.1", true},
		{"*.0.0.1", "127.0.0.1", false},
		{"2001:db8::1", "2001:0db8:0:0:0:0:0:1", true},
		{"localhost", "localhost", true},
	} {
		t.Run(tt.domain+"/"+tt.host, func(t *testing.T) {
			r := ExecTrustRule{Command: "kubectl", Domains: []string{tt.domain}}
			if err := r.Validate(); err != nil {
				t.Fatal(err)
			}
			if got := r.MatchesHost(tt.host); got != tt.want {
				t.Fatalf("MatchesHost(%q) = %v, want %v", tt.host, got, tt.want)
			}
		})
	}
}

func TestExecTrustConfig(t *testing.T) {
	text := `
kubeconfigTrust:
  execAllowlist:
    - command: kubectl
      argsPrefix: [gardenlogin, get-client-certificate]
      domains: [example.com, "*.example.com"]
    - command: /opt/homebrew/bin/gke-gcloud-auth-plugin
      domains: [gke.example.com]
    - command: /opt/homebrew/Cellar/kubernetes-cli/1.*.0/bin/kubectl
      argsPrefix: [gardenlogin]
      domains: [api.example.com]
    - command: /opt/*/bin/kube*
      domains: [api.example.com]
`
	e := Load(write(t, map[string]string{File: text}))
	if len(e.Errors) != 0 {
		t.Fatal(e.Errors)
	}
	want := []ExecTrustRule{
		{Command: "kubectl", ArgsPrefix: []string{"gardenlogin", "get-client-certificate"}, Domains: []string{"example.com", "*.example.com"}},
		{Command: "/opt/homebrew/bin/gke-gcloud-auth-plugin", Domains: []string{"gke.example.com"}},
		{Command: "/opt/homebrew/Cellar/kubernetes-cli/1.*.0/bin/kubectl", ArgsPrefix: []string{"gardenlogin"}, Domains: []string{"api.example.com"}},
		{Command: "/opt/*/bin/kube*", Domains: []string{"api.example.com"}},
	}
	if diff := cmp.Diff(want, e.Config.KubeconfigTrust.ExecAllowlist); diff != "" {
		t.Error(diff)
	}
	if len(Defaults("").Config.KubeconfigTrust.ExecAllowlist) != 0 {
		t.Fatal("default policy must require review")
	}
}

func TestInvalidExecTrustRules(t *testing.T) {
	for _, rule := range []string{
		`{domains: [example.com]}`,
		`{command: kubectl}`,
		`{command: kubectl, domains: []}`,
		`{command: kubectl, domains: [""]}`,
		`{command: kubectl, domains: ["*"]}`,
		`{command: kubectl, domains: ["*example.com"]}`,
		`{command: kubectl, domains: ["api.*.com"]}`,
		`{command: kubectl, domains: ["*."]}`,
		`{command: kubectl, domains: ["*.127.0.0.1"]}`,
		`{command: kubectl, domains: ["*.127.0.0.1."]}`,
		`{command: kubectl, domains: ["https://example.com"]}`,
		`{command: kubectl, domains: ["example.com:443"]}`,
		`{command: kubectl, domains: ["example.com/path"]}`,
		`{command: kubectl, domains: ["a..example.com"]}`,
		`{command: kubectl, domains: ["-a.example.com"]}`,
		`{command: kubectl, domains: ["[::1]"]}`,
		`{command: kubectl, domains: ["fe80::1%en0"]}`,
		`{command: ./kubectl, domains: [example.com]}`,
		`{command: ../kubectl, domains: [example.com]}`,
		`{command: "~/bin/kubectl", domains: [example.com]}`,
		`{command: "*", domains: [example.com]}`,
		`{command: "kube*", domains: [example.com]}`,
		`{command: "bin/*", domains: [example.com]}`,
		`{command: "./bin/*", domains: [example.com]}`,
		`{command: "/bin/kube?tl", domains: [example.com]}`,
		`{command: "/bin/kube[ct]tl", domains: [example.com]}`,
		`{command: '/bin/kube\*', domains: [example.com]}`,
		`{command: '/bin/kube*\', domains: [example.com]}`,
		`{command: "kubectl gardenlogin", domains: [example.com]}`,
		`{command: kubectl, argsPrefix: ["\0"], domains: [example.com]}`,
	} {
		t.Run(rule, func(t *testing.T) {
			text := "kubeconfigTrust:\n  execAllowlist:\n    - " + rule + "\n    - {command: good, domains: [good.example]}\n"
			e := Load(write(t, map[string]string{File: text}))
			if len(e.Errors) != 1 || !strings.Contains(e.Errors[0], "kubeconfigTrust.execAllowlist[0]") {
				t.Fatalf("missing validation error: %v", e.Errors)
			}
			if rules := e.Config.KubeconfigTrust.ExecAllowlist; len(rules) != 1 || rules[0].Command != "good" {
				t.Fatalf("invalid rule must be discarded: %+v", rules)
			}
		})
	}
}

func TestExecTrustRequiresStrictConfig(t *testing.T) {
	for _, text := range []string{
		`kubeconfigTrust: {execAllowlist: [{command: kubectl, argPrefix: [gardenlogin], domains: [example.com]}]}`,
		`kubeconfigTrust: {execAllowlist: [{command: kubectl, domains: [one.example], domains: [two.example]}]}`,
		`kubeconfigTrust: {execAllowlist: [{command: kubectl, domains: [example.com]}, {command: [wrong-type]}]}`,
		`kubeconfigTrust: {execAllowlist: [{command: kubectl, domains: [example.com]}]}
unknownSetting: true`,
	} {
		t.Run(text, func(t *testing.T) {
			e := Load(write(t, map[string]string{File: text}))
			if len(e.Errors) == 0 || len(e.Config.KubeconfigTrust.ExecAllowlist) != 0 {
				t.Fatalf("malformed config granted trust: rules %+v, errors %v", e.Config.KubeconfigTrust, e.Errors)
			}
		})
	}
}
