package bridge

import (
	"errors"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/gardener"
	"github.com/dguendisch/kubewing/internal/source"
)

// SaveFavorite stars an entry's line in favorites.yaml (a shoot's with its
// control plane), or edits its favorite: the nickname ("" none) and where
// it starts (empty: as any pick).
func (s *Service) SaveFavorite(e ClusterEntry, nickname string, start config.Start) error {
	if e.Garden == "" && e.Context == "" && len(e.Kubeconfig) == 0 {
		return errors.New("not a cluster to star")
	}
	_, err := s.opts.Favorites.Save(e.Cluster, nickname, &start)
	return err
}

// UnfavoriteCluster unstars an entry's line.
func (s *Service) UnfavoriteCluster(e ClusterEntry) error {
	return s.opts.Favorites.Remove(e.Cluster)
}

// PaneFavorite is the line ⌘⇧O lists for the cluster a pane shows (its
// spec's cluster, the context name it resolved to, its namespace and
// resource), its favorite's form to fill: a starred one's nickname and
// start, else the pane's resource and namespace (unless that's where the
// cluster starts anyway; a control plane always starts in its shoot's).
// It writes nothing.
func (s *Service) PaneFavorite(cluster, context, namespace, resource string) (ClusterEntry, error) {
	c, def, cp, err := s.paneCluster(cluster, context, namespace)
	if err != nil {
		return ClusterEntry{}, err
	}
	cfg, _ := s.gardenConfig()
	line := s.pair(cfg, []ClusterEntry{s.entry(cfg, c, "pane")})
	favs, _ := s.opts.Favorites.List()
	if len(markFavorites(favs, line)) > 0 {
		return line[0], nil
	}
	e := line[0]
	start := config.Start{Resource: resource}
	if !cp && namespace != def {
		start.Namespace = namespace
		if namespace == "" {
			start.Namespace = "*"
		}
	}
	if start != (config.Start{}) {
		e.Start = &start
	}
	return e, nil
}

// paneCluster is the cluster a pane shows as ⌘⇧O names it, where the
// cluster starts by itself (def), and whether the pane is a control plane:
// a Gardener target (Location's), else its kubeconfig files and the context
// the pane resolved (as recent clusters are recorded). A kubeconfig built
// in memory (a clipboard import) can't be named again.
func (s *Service) paneCluster(cluster, context, namespace string) (c config.Cluster, def string, cp bool, err error) {
	if t, ok := s.paneTarget(cluster, namespace); ok {
		switch {
		case t.Shoot != "" && (t.Seed == "" || t.ControlPlane):
			// a shoot, or a control plane resolved for this namespace
			c = targetCluster(t)
			return c, "", c.ControlPlane, nil
		case t.Seed != "":
			if project, shoot, isCP := gardener.ShootOfNamespace(namespace); isCP {
				return config.Cluster{Garden: t.Garden, Project: project, Shoot: shoot, ControlPlane: true}, "", true, nil
			}
			return config.Cluster{Garden: t.Garden, Seed: t.Seed}, "", false, nil
		default:
			return config.Cluster{Garden: t.Garden}, "", false, nil
		}
	}
	if key := source.ConfigKey(cluster); key != "" {
		return config.Cluster{}, "", false, errors.New("this cluster isn't in a kubeconfig file (imported from the clipboard?): it can't be starred")
	}
	_, files, err := source.Kubeconfig(cluster)
	if err != nil {
		return config.Cluster{}, "", false, err
	}
	if len(files) == 0 {
		return config.Cluster{}, "", false, errors.New("this cluster isn't in a kubeconfig file: it can't be starred")
	}
	ctx := context
	if ctx == "" {
		_, ctx = source.SplitCluster(cluster)
	}
	_, cur, ns, err := source.Contexts(cluster)
	if ctx == "" && err == nil {
		ctx = cur
	}
	if ctx == "" {
		return config.Cluster{}, "", false, errors.New("the pane's context isn't known yet")
	}
	return config.Cluster{Kubeconfig: files, Context: ctx}, ns[ctx], false, nil
}
