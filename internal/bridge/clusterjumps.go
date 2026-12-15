package bridge

import (
	"context"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/source"
)

// ClusterJump is a jump menu entry to another cluster: a Gardener object's
// shoot, control plane or seed, opened as a pick in the clusters dialog
// (OpenCluster), only once chosen: resolving it may ask to log in.
type ClusterJump struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Type is the start of Label naming the kind of cluster ("shoot", "control plane", "seed").
	Type  string       `json:"type,omitempty"`
	Entry ClusterEntry `json:"entry"`
	// Target is where the opened cluster lands (its namespace "" = the one
	// it opens in); nil: listing nothing, ⌘O over it.
	Target *relations.Target `json:"target,omitempty"`
}

// clusterJumps are the clusters a Gardener object of a garden leads to: a
// shoot's own and its control plane, a seed's (and a managed seed's shoot's
// control plane too). On a seed's cluster, a row in a shoot's control plane
// namespace (or that namespace's row) leads to the shoot's Shoot object in
// its garden, and on a shoot's own cluster any row to that shoot's. Nothing for other rows or clusters gardenctl's config doesn't
// tell. A Seed row looks up its ManagedSeed in the current garden;
// OpenCluster resolves the destination only when picked.
func (s *Service) clusterJumps(ctx context.Context, cluster, paneNamespace string, obj *unstructured.Unstructured, kind, group string) []ClusterJump {
	if g, _, ok := strings.Cut(obj.GetAPIVersion(), "/"); ok {
		group = g
	}
	if j, ok := s.gardenShootJump(cluster, paneNamespace, obj, kind, group); ok {
		return []ClusterJump{j}
	}
	var seed string
	switch {
	case kind == "Shoot" && group == "core.gardener.cloud":
	case kind == "Seed" && group == "core.gardener.cloud":
		seed = obj.GetName()
	case kind == "ManagedSeed" && group == "seedmanagement.gardener.cloud":
		seed = obj.GetName()
	default:
		return nil
	}
	cfg, err := s.gardenConfig()
	if err != nil {
		return nil
	}
	g, ok := s.gardenOf(cfg, cluster)
	if !ok {
		return nil
	}
	shoot := func(namespace, name string, cp bool, typ, label string) ClusterJump {
		t := gardener.Target{Garden: g.Identity, Namespace: namespace, Shoot: name, ControlPlane: cp}
		id := "cluster:shoot"
		if cp {
			id = "cluster:controlPlane"
		}
		return ClusterJump{ID: id, Label: typ + label, Type: typ, Entry: s.entry(cfg, targetCluster(t), "jump")}
	}
	if seed == "" {
		return []ClusterJump{
			shoot(obj.GetNamespace(), obj.GetName(), false, "shoot", " "+obj.GetName()),
			shoot(obj.GetNamespace(), obj.GetName(), true, "control plane", " of "+obj.GetName()),
		}
	}
	t := gardener.Target{Garden: g.Identity, Seed: seed}
	out := []ClusterJump{{ID: "cluster:seed", Label: "seed " + seed, Type: "seed", Entry: s.entry(cfg, targetCluster(t), "jump")}}
	// a managed seed is a shoot (in project garden), whose control plane is on another seed
	ms := obj
	if kind == "Seed" {
		if s.opts.Gardener.Lookup == nil {
			return out
		}
		ms, err = s.opts.Gardener.Lookup.GetObject(ctx, cluster, "managedseeds.seedmanagement.gardener.cloud", "garden", seed)
		if err != nil {
			// Unmanaged, or no access to tell: opening the seed is still offered.
			return out
		}
	}
	name, _, _ := unstructured.NestedString(ms.Object, "spec", "shoot", "name")
	if name == "" {
		name = seed
	}
	out = append(out, shoot(ms.GetNamespace(), name, true, "control plane", " of shoot "+name))
	return out
}

// gardenShootJump: from a row in a shoot's control plane namespace
// (shoot--<project>--<name>), or that namespace's own row, on a seed's
// cluster (a seed, a control plane), the Shoot object in its garden; from
// any other row on a shoot's own cluster, that shoot's. The garden opens in
// the project's namespace (looked up when picked), on shoots narrowed to
// the one. Connects nowhere.
func (s *Service) gardenShootJump(cluster, paneNamespace string, obj *unstructured.Unstructured, kind, group string) (ClusterJump, bool) {
	ns := obj.GetNamespace()
	if kind == "Namespace" && group == "" {
		ns = obj.GetName()
	}
	project, name, ok := gardener.ShootOfNamespace(ns)
	l := s.Location(cluster, paneNamespace)
	if !ok && l.Plane == "shoot" {
		project, name, ok = l.Project, l.Shoot, l.Project != "" && l.Shoot != ""
	}
	if !ok || l.Garden == "" || l.Plane == "garden" {
		return ClusterJump{}, false
	}
	cfg, err := s.gardenConfig()
	if err != nil {
		return ClusterJump{}, false
	}
	t := gardener.Target{Garden: l.Garden, Project: project}
	return ClusterJump{
		ID:     "cluster:gardenShoot",
		Label:  "shoot " + project + "/" + name + " in the garden",
		Type:   "shoot",
		Entry:  s.entry(cfg, targetCluster(t), "jump"),
		Target: &relations.Target{Resource: "shoots", Filter: relations.NameFilter(name)},
	}, true
}

// gardenOf is the garden of gardenctl's config a cluster is: the one ⌘⇧O
// opened (registered by its identity), else the one whose kubeconfig points
// at the same API server (a garden opened from a kubeconfig of its own).
func (s *Service) gardenOf(cfg gardener.Config, cluster string) (gardener.Garden, bool) {
	if s.opts.Gardener == nil {
		return gardener.Garden{}, false
	}
	if id, ok := strings.CutPrefix(source.ConfigKey(cluster), "garden:"); ok {
		return cfg.Garden(id)
	}
	server, err := source.Server(cluster)
	if err != nil || server == "" {
		return gardener.Garden{}, false
	}
	for _, g := range cfg.Gardens {
		if g.Problem() != "" {
			continue
		}
		if gs, err := g.Server(); err == nil && sameServer(gs, server) {
			return g, true
		}
	}
	return gardener.Garden{}, false
}

// sameServer compares API server URLs, a default port and a trailing slash aside.
func sameServer(a, b string) bool {
	norm := func(u string) string {
		u = strings.TrimSuffix(strings.ToLower(u), "/")
		return strings.TrimSuffix(u, ":443")
	}
	return norm(a) == norm(b)
}
