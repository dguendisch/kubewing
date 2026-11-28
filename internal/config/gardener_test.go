package config

import (
	"strings"
	"testing"
)

func TestUnmanagedSeedMappings(t *testing.T) {
	dir := write(t, map[string]string{File: `
gardener:
  unmanagedSeeds:
    - garden: landscape-x
      seed: seed-y
      gke: {cluster: cluster-a, region: europe-west1, project: project-c}
    - garden: landscape-z
      seed: seed-y
      gke: {cluster: other, region: us-central1, project: "123456789"}
`})
	e := Load(dir)
	if len(e.Errors) != 0 || len(e.Config.Gardener.UnmanagedSeeds) != 2 {
		t.Fatalf("load: %+v, %v", e.Config.Gardener, e.Errors)
	}
	m := e.Config.Gardener.UnmanagedSeeds[0]
	if m.Garden != "landscape-x" || m.Seed != "seed-y" || *m.GKE != (GKECluster{Cluster: "cluster-a", Region: "europe-west1", Project: "project-c"}) {
		t.Fatalf("mapping: %+v", m)
	}
}

func TestInvalidUnmanagedSeedMappings(t *testing.T) {
	for _, tc := range []struct{ entry, problem string }{
		{`{seed: y, gke: {cluster: a, region: b, project: c}}`, "garden"},
		{`{garden: x, gke: {cluster: a, region: b, project: c}}`, "seed"},
		{`{garden: x, seed: y}`, "gke is required"},
		{`{garden: x, seed: y, aws: {cluster: a}}`, "unknown field"},
		{`{garden: x, seed: y, gke: {region: b, project: c}}`, "gke.cluster"},
		{`{garden: x, seed: y, gke: {cluster: a, project: c}}`, "gke.region"},
		{`{garden: x, seed: y, gke: {cluster: a, region: b}}`, "gke.project"},
		{`{garden: x, seed: y, gke: {cluster: --flags-file=bad, region: b, project: c}}`, "gke.cluster"},
		{`{garden: x, seed: y, gke: {cluster: a, region: b, project: 'c; echo bad'}}`, "gke.project"},
	} {
		t.Run(tc.entry, func(t *testing.T) {
			errs, e := Check(t.TempDir(), File, "gardener:\n  unmanagedSeeds:\n    - "+tc.entry+"\n")
			if !strings.Contains(strings.Join(errs, "\n"), tc.problem) || len(e.Config.Gardener.UnmanagedSeeds) != 0 {
				t.Fatalf("loaded %+v, errors %v; want %s", e.Config.Gardener, errs, tc.problem)
			}
		})
	}
	// A duplicate cannot silently replace the earlier target.
	entry := "    - {garden: x, seed: y, gke: {cluster: a, region: b, project: c}}\n"
	errs, e := Check(t.TempDir(), File, "gardener:\n  unmanagedSeeds:\n"+entry+entry)
	if len(errs) != 1 || !strings.Contains(errs[0], "duplicate mapping") || len(e.Config.Gardener.UnmanagedSeeds) != 1 {
		t.Fatalf("duplicate: %+v, %v", e.Config.Gardener, errs)
	}
}
