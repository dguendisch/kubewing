package source

import (
	"bytes"
	"context"
	"fmt"
	"maps"
	"slices"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
)

type NodeMetricCatalog interface {
	NodeMetricCatalog(context.Context, string, nodeexporter.Config, []string) (nodeexporter.Catalog, error)
}

func (o *ClusterOpener) NodeMetricCatalog(ctx context.Context, cluster string, cfg nodeexporter.Config, nodes []string) (nodeexporter.Catalog, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return nodeexporter.Catalog{}, err
	}
	return c.NodeMetricCatalog(ctx, cfg, nodes)
}

func (c *Cluster) NodeMetricCatalog(ctx context.Context, cfg nodeexporter.Config, nodes []string) (nodeexporter.Catalog, error) {
	out := nodeexporter.Catalog{Metrics: []nodeexporter.MetricInfo{}, Collectors: []string{}}
	cfg = cfg.Defaults()
	if err := cfg.Validate(); err != nil {
		return out, err
	}
	pods, err := c.exporterPods(ctx, cfg, nodes)
	if err != nil {
		return out, err
	}
	out.Available = len(pods)
	if len(pods) == 0 {
		return out, fmt.Errorf("no ready node-exporter pods (%s in %s)", cfg.LabelSelector, cfg.Namespace)
	}
	names := slices.Sorted(maps.Keys(pods))
	for _, name := range names[:min(len(names), nodeexporter.CatalogSampleLimit)] {
		// Completion must see metrics beyond the currently configured collectors.
		body, err := c.exporterBody(ctx, cfg, pods[name].Name, nil)
		if err == nil {
			err = out.Add(bytes.NewReader(body))
		}
		if err != nil && out.Warning == "" {
			out.Warning = name + ": " + err.Error()
		}
		if ctx.Err() != nil {
			return out, ctx.Err()
		}
	}
	if out.Sampled == 0 {
		return out, fmt.Errorf("no exporter metrics could be read: %s", out.Warning)
	}
	return out, nil
}
