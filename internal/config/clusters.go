package config

import (
	"os"
	"path/filepath"
	"slices"
	"sync"
	"time"

	"sigs.k8s.io/yaml"
)

// ClustersFile is where kubewing remembers the clusters it opened.
const ClustersFile = "clusters.yaml"

// Recent cluster count bounds and default.
const (
	DefaultRecentClusters = 100
	MaxRecentClusters     = 10_000
)

// Clusters configures the recently opened clusters and the clusters dialog.
type Clusters struct {
	// RecentLimit bounds saved clusters and the list merged with gardenctl
	// sessions. 0 = the default (100); configured gardens are listed separately.
	RecentLimit int `json:"recentLimit"`
}

// Limit returns the validated recent cluster limit, or the default.
func (c Clusters) Limit() int {
	if c.RecentLimit < 1 || c.RecentLimit > MaxRecentClusters {
		return DefaultRecentClusters
	}
	return c.RecentLimit
}

// StoreLimit is the limit for the saved clusters: the configured one, or
// while config.yaml has an error that may hide it, the maximum, so that a
// typo doesn't permanently drop the older entries (the list still shows only
// Config.Clusters.Limit()).
func (e Effective) StoreLimit() int {
	if e.KeepClusters {
		return MaxRecentClusters
	}
	return e.Config.Clusters.Limit()
}

// Cluster is a cluster opened before: a kubeconfig's context, or a Gardener
// target (Garden set): a garden, project, shoot, control plane or seed.
type Cluster struct {
	// Kubeconfig are the files of a kubeconfig ("" entries none: ~/.kube/config); Context its context.
	Kubeconfig []string `json:"kubeconfig,omitempty"`
	Context    string   `json:"context,omitempty"`

	Garden       string `json:"garden,omitempty"`
	Project      string `json:"project,omitempty"`
	Namespace    string `json:"namespace,omitempty"`
	Shoot        string `json:"shoot,omitempty"`
	ControlPlane bool   `json:"controlPlane,omitempty"`
	// Seed is a seed of its own (no Shoot): its cluster, all namespaces.
	Seed string `json:"seed,omitempty"`

	Used time.Time `json:"used"`
}

// Same reports whether c and o are the same cluster (when used aside).
func (c Cluster) Same(o Cluster) bool {
	if c.Garden != "" || o.Garden != "" {
		// a project's namespace or its name: either names it
		sameProject := c.Project == o.Project && (c.Project != "" || c.Namespace == o.Namespace) ||
			c.Namespace != "" && c.Namespace == o.Namespace
		return c.Garden == o.Garden && c.Seed == o.Seed && c.Shoot == o.Shoot && c.ControlPlane == o.ControlPlane && sameProject
	}
	return c.Context == o.Context && slices.Equal(c.Kubeconfig, o.Kubeconfig)
}

// ClusterStore reads and writes dir/clusters.yaml; dir "" keeps it in memory only.
type ClusterStore struct {
	dir string

	mu    sync.Mutex
	list  []Cluster
	limit int
}

// OpenClusters loads dir/clusters.yaml; a missing or unreadable file is an empty list.
// limit is applied while loading so larger histories survive a restart.
func OpenClusters(dir string, limit int) *ClusterStore {
	s := &ClusterStore{dir: dir, limit: (Clusters{RecentLimit: limit}).Limit()}
	if dir == "" {
		return s
	}
	b, err := os.ReadFile(filepath.Join(dir, ClustersFile))
	if err != nil {
		return s
	}
	var f struct {
		Clusters []Cluster `json:"clusters"`
	}
	if yaml.Unmarshal(b, &f) == nil {
		s.list = f.Clusters
		if len(s.list) > s.limit {
			s.list = s.list[:s.limit]
		}
	}
	return s
}

// List returns the recent clusters, the latest first.
func (s *ClusterStore) List() []Cluster {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.list)
}

// SetLimit applies a new limit, dropping the oldest entries and saving if needed.
func (s *ClusterStore) SetLimit(limit int) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.limit = (Clusters{RecentLimit: limit}).Limit()
	if len(s.list) <= s.limit {
		return nil
	}
	s.list = slices.Clone(s.list[:s.limit])
	return s.save()
}

// Add moves c to the front (up to the configured limit) and saves. The same
// cluster used again within a minute isn't written again.
func (s *ClusterStore) Add(c Cluster) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.list) > 0 && s.list[0].Same(c) && c.Used.Sub(s.list[0].Used) < time.Minute {
		return nil
	}
	s.list = slices.DeleteFunc(s.list, c.Same)
	s.list = append([]Cluster{c}, s.list...)
	if len(s.list) > s.limit {
		s.list = s.list[:s.limit]
	}
	return s.save()
}

// Remove drops c from the list and saves; an unknown one is a no-op.
func (s *ClusterStore) Remove(c Cluster) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := len(s.list)
	if s.list = slices.DeleteFunc(s.list, c.Same); len(s.list) == n {
		return nil
	}
	return s.save()
}

func (s *ClusterStore) save() error {
	return writeAtomic(s.dir, ClustersFile, "# Written by kubewing (recently opened clusters, the latest first); safe to delete.\n", struct {
		Clusters []Cluster `json:"clusters"`
	}{s.list})
}
