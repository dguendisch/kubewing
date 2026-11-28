package config

import (
	"fmt"
	"regexp"
	"strings"
)

// Gardener adds kubewing-specific settings to gardenctl's garden definitions.
type Gardener struct {
	UnmanagedSeeds []SeedMapping `json:"unmanagedSeeds,omitempty"`
}

// SeedMapping selects a provider for one unmanaged seed in a garden. Provider
// settings are separate blocks so other providers can be added beside GKE.
type SeedMapping struct {
	Garden string      `json:"garden"` // gardenctl identity, not its alias
	Seed   string      `json:"seed"`
	GKE    *GKECluster `json:"gke,omitempty"`
}

// GKECluster identifies a regional GKE cluster. Authentication uses gcloud's
// active configuration and login, not Application Default Credentials.
type GKECluster struct {
	Cluster string `json:"cluster"`
	Region  string `json:"region"`
	Project string `json:"project"`
}

var gkeName = regexp.MustCompile(`^[a-z][a-z0-9-]*$`)
var gcpProject = regexp.MustCompile(`^[a-z0-9][a-z0-9.:-]*$`)

func (m SeedMapping) Validate() error {
	for _, f := range []struct{ name, value string }{{"garden", m.Garden}, {"seed", m.Seed}} {
		if f.value == "" || strings.TrimSpace(f.value) != f.value {
			return fmt.Errorf("%s is required and must not have surrounding whitespace", f.name)
		}
	}
	if m.GKE == nil {
		return fmt.Errorf("gke is required (the only supported seed provider)")
	}
	return m.GKE.Validate()
}

func (g GKECluster) Validate() error {
	for _, f := range []struct {
		name, value string
		pattern     *regexp.Regexp
	}{
		{"cluster", g.Cluster, gkeName},
		{"region", g.Region, gkeName},
		{"project", g.Project, gcpProject},
	} {
		if !f.pattern.MatchString(f.value) {
			return fmt.Errorf("gke.%s must be a nonempty %s name, got %q", f.name, f.name, f.value)
		}
	}
	return nil
}
