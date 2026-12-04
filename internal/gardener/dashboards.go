package gardener

import (
	"context"
	"net/url"
	"slices"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// Dashboard is an observability UI of a shoot's control plane, one of its
// advertised addresses.
type Dashboard struct {
	Label string `json:"label"`
	URL   string `json:"url"`
}

// dashboards name the UIs by what their address contains, in menu order.
var dashboards = []struct{ match, label string }{
	{"plutono", "Plutono"},
	{"victoria-logs", "VictoriaLogs"},
	{"prometheus", "Prometheus"},
}

// Dashboards are the shoot's advertised addresses that are an observability
// UI (their URL or name contains plutono, victoria-logs or prometheus),
// named after the UI, ordered by UI. Only web links; each URL once.
func Dashboards(shoot *unstructured.Unstructured) []Dashboard {
	addrs := addresses(shoot)
	var out []Dashboard
	for _, d := range dashboards {
		for _, a := range addrs {
			u, err := url.Parse(a.URL)
			if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
				continue
			}
			if !strings.Contains(strings.ToLower(a.URL), d.match) && !strings.Contains(strings.ToLower(a.Name), d.match) {
				continue
			}
			if slices.ContainsFunc(out, func(x Dashboard) bool { return x.URL == a.URL }) {
				continue
			}
			out = append(out, Dashboard{Label: d.label, URL: a.URL})
		}
	}
	return out
}

// ManagedSeedShoot is the shoot (of project garden) a seed is, read in a
// garden's cluster; nil for an unmanaged seed.
func ManagedSeedShoot(ctx context.Context, l Lookup, garden, seed string) (*unstructured.Unstructured, error) {
	ms, err := l.GetObject(ctx, garden, managedSeeds, "garden", seed)
	if apierrors.IsNotFound(err) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	name, _, _ := unstructured.NestedString(ms.Object, "spec", "shoot", "name")
	if name == "" {
		name = seed
	}
	return l.GetObject(ctx, garden, shoots, "garden", name)
}

// Shoot reads a target's shoot in its garden, and returns the garden's
// cluster with it. It connects to the garden (which may ask to log in).
func (r *Resolver) Shoot(ctx context.Context, t Target) (string, *unstructured.Unstructured, error) {
	garden, g, err := r.GardenCluster(t.Garden)
	if err != nil {
		return "", nil, err
	}
	t.Garden = g.Identity
	if err := r.projectNamespace(ctx, garden, &t); err != nil {
		return "", nil, err
	}
	s, err := r.findShoot(ctx, garden, t)
	if err != nil {
		return "", nil, err
	}
	return garden, s, nil
}
