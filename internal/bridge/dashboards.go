package bridge

import (
	"context"
	"errors"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/gardener"
)

// ObservabilityGroup is one cluster's links in the menu: a namespaced
// shoot's, the shoot's or its seed's. Note says why it has none.
type ObservabilityGroup struct {
	Label string               `json:"label"`
	Of    string               `json:"of"`
	Links []gardener.Dashboard `json:"links"`
	Note  string               `json:"note,omitempty"`
}

// ObservabilityLinksResult lists the groups in menu order.
type ObservabilityLinksResult struct {
	Groups []ObservabilityGroup `json:"groups"`
}

// group is a shoot's links, or why there are none.
func group(label, of string, shoot *unstructured.Unstructured) ObservabilityGroup {
	g := ObservabilityGroup{Label: label, Of: of, Links: append([]gardener.Dashboard{}, gardener.Dashboards(shoot)...)}
	if len(g.Links) == 0 {
		g.Note = of + " advertises none"
	}
	return g
}

// ObservabilityLinks are the observability UIs (Plutono, VictoriaLogs,
// Prometheus) of the shoot a row is (a Shoot of a garden) or the pane is
// on (the shoot's cluster or its control plane), then, the shoot running
// on a managed seed, the seed's: their advertised addresses, a group each.
// On a seed's cluster, a row in (or a pane on) a shoot's control plane
// namespace lists that shoot's first ("Namespaced Shoot links").
// Asked for only when the jump menu's entry is opened: a pane on a shoot
// reads it in the garden (which may ask to log in).
func (s *Service) ObservabilityLinks(paneID, key string) (ObservabilityLinksResult, error) {
	pn, obj, err := s.rowObject(paneID, key)
	if err != nil {
		return ObservabilityLinksResult{}, err
	}
	pn.mu.Lock()
	p, res := pn.p, pn.res
	pn.mu.Unlock()
	kind := obj.GetKind()
	if kind == "" {
		kind = res.Kind
	}
	var lookup gardener.Lookup
	if s.opts.Gardener != nil {
		lookup = s.opts.Gardener.Lookup
	}
	cluster, namespace := p.Source.Cluster, p.Source.Namespace
	row := shootRow(obj, kind, res.GVR.Group)
	paneShoot, onShoot := s.shootTarget(cluster, namespace)
	hosted, isHosted := s.namespacedShoot(cluster, namespace, obj.GetNamespace())
	if !row && (lookup == nil || !onShoot && !isHosted) {
		return ObservabilityLinksResult{}, errors.New("not a shoot, nor on one")
	}
	ctx, cancel := context.WithTimeout(context.Background(), resolveTimeout)
	defer cancel()
	resolver := func() (gardener.Resolver, error) {
		cfg, err := s.gardenConfig()
		return gardener.Resolver{Config: cfg, Lookup: lookup, UnmanagedSeeds: s.Config().Config.Gardener.UnmanagedSeeds}, err
	}
	out := ObservabilityLinksResult{Groups: []ObservabilityGroup{}}
	if isHosted {
		r, err := resolver()
		if err != nil {
			return ObservabilityLinksResult{}, err
		}
		of := "shoot " + hosted.Project + "/" + hosted.Shoot
		if _, sh, err := r.Shoot(ctx, hosted); err != nil {
			out.Groups = append(out.Groups, ObservabilityGroup{Label: "Namespaced Shoot links", Of: of, Links: []gardener.Dashboard{}, Note: of + ": " + shortErr(err)})
		} else {
			out.Groups = append(out.Groups, group("Namespaced Shoot links", of, sh))
		}
	}
	garden, shoot := cluster, obj
	if !row {
		if !onShoot {
			return out, nil
		}
		r, err := resolver()
		if err != nil {
			return ObservabilityLinksResult{}, err
		}
		if garden, shoot, err = r.Shoot(ctx, paneShoot); err != nil {
			return ObservabilityLinksResult{}, err
		}
	}
	project := gardener.Target{Namespace: shoot.GetNamespace()}.ProjectName()
	out.Groups = append(out.Groups, group("Shoot links", "shoot "+project+"/"+shoot.GetName(), shoot))
	seed, _, _ := unstructured.NestedString(shoot.Object, "spec", "seedName")
	if seed == "" || lookup == nil {
		return out, nil
	}
	of := "seed " + seed
	ss, err := gardener.ManagedSeedShoot(ctx, lookup, garden, seed)
	switch {
	case err != nil:
		out.Groups = append(out.Groups, ObservabilityGroup{Label: "Seed links", Of: of, Links: []gardener.Dashboard{}, Note: of + ": " + shortErr(err)})
	case ss == nil:
		out.Groups = append(out.Groups, ObservabilityGroup{Label: "Seed links", Of: of, Links: []gardener.Dashboard{}, Note: of + " isn't a managed seed"})
	default:
		out.Groups = append(out.Groups, group("Seed links", of, ss))
	}
	return out, nil
}

// observable: the jump menu offers ObservabilityLinks for the row (a
// shoot's, any on a pane on a shoot, one in a shoot's control plane
// namespace on a seed's cluster). Connects nowhere.
func (s *Service) observable(cluster, namespace string, obj *unstructured.Unstructured, kind, group string) bool {
	if shootRow(obj, kind, group) {
		return true
	}
	if s.opts.Gardener == nil || s.opts.Gardener.Lookup == nil {
		return false
	}
	_, onShoot := s.shootTarget(cluster, namespace)
	_, hosted := s.namespacedShoot(cluster, namespace, obj.GetNamespace())
	return onShoot || hosted
}

// namespacedShoot is the shoot whose control plane namespace
// (shoot--<project>--<name>) the row is in, else the pane is on, on a
// Gardener cluster other than a garden; not a control plane pane's own
// shoot (its links are the pane's). Connects nowhere.
func (s *Service) namespacedShoot(cluster, paneNamespace, rowNamespace string) (gardener.Target, bool) {
	project, name, ok := gardener.ShootOfNamespace(rowNamespace)
	if !ok {
		project, name, ok = gardener.ShootOfNamespace(paneNamespace)
	}
	if !ok {
		return gardener.Target{}, false
	}
	l := s.Location(cluster, paneNamespace)
	if l.Garden == "" || l.Plane == "garden" || l.Plane == "controlPlane" && l.Project == project && l.Shoot == name {
		return gardener.Target{}, false
	}
	return gardener.Target{Garden: l.Garden, Project: project, Shoot: name}, true
}

// shootRow: the row is a Gardener Shoot (its apiVersion's group, else the pane's type's).
func shootRow(obj *unstructured.Unstructured, kind, group string) bool {
	if g, _, ok := strings.Cut(obj.GetAPIVersion(), "/"); ok {
		group = g
	}
	return kind == "Shoot" && group == "core.gardener.cloud"
}

// shootTarget is the shoot a pane (cluster and namespace) is on, its own
// cluster or its control plane, as Location tells. Connects nowhere.
func (s *Service) shootTarget(cluster, namespace string) (gardener.Target, bool) {
	l := s.Location(cluster, namespace)
	if l.Plane != "shoot" && l.Plane != "controlPlane" {
		return gardener.Target{}, false
	}
	t := gardener.Target{Garden: l.Garden, Project: l.Project, Shoot: l.Shoot}
	// the target opened knows the shoot's namespace: no project to look up
	if o, ok := s.paneTarget(cluster, namespace); ok && o.Shoot == l.Shoot && o.ProjectName() == l.Project {
		t.Namespace = o.Namespace
	}
	return t, true
}
