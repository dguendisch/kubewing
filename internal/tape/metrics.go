package tape

import (
	"context"
	"fmt"
	"strings"

	"k8s.io/apimachinery/pkg/api/resource"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/source"
)

// Usage implements source.Metrics from the tape's metrics, honoring the
// source's namespace (label selectors are ignored).
func (o *Opener) Usage(_ context.Context, _ string, k source.Key, _ string) (map[string]source.Usage, error) {
	t, ok := o.Tapes[k.Resource]
	if !ok || t.Metrics == nil {
		return nil, fmt.Errorf("%w: the server could not find the requested resource", source.ErrNoMetrics)
	}
	out := map[string]source.Usage{}
	for key, u := range t.Metrics {
		if ns, _, _ := strings.Cut(key, "/"); k.Namespace != "" && k.Namespace != "*" && ns != "" && ns != k.Namespace {
			continue
		}
		cpu, err := resource.ParseQuantity(u.CPU)
		if err != nil {
			return nil, fmt.Errorf("metrics %s: cpu: %w", key, err)
		}
		mem, err := resource.ParseQuantity(u.Memory)
		if err != nil {
			return nil, fmt.Errorf("metrics %s: memory: %w", key, err)
		}
		out[key] = source.Usage{CPU: cpu.MilliValue(), Memory: mem.Value()}
	}
	return out, nil
}

// NodeMetrics serves the same text parser as a real pod proxy.
func (o *Opener) NodeMetrics(_ context.Context, _ string, _ nodeexporter.Config, nodes []string, cols []nodeexporter.Column) (map[string]nodeexporter.Values, error) {
	out := map[string]nodeexporter.Values{}
	var first error
	for _, node := range nodes {
		text := ""
		for _, tape := range o.Tapes {
			if body, ok := tape.NodeExporter[node]; ok {
				text = body
				break
			}
		}
		if text == "" {
			if first == nil {
				first = fmt.Errorf("%s: no ready exporter pod", node)
			}
			continue
		}
		values, err := nodeexporter.Decode(strings.NewReader(text), cols)
		if values != nil {
			out[node] = values
		}
		if err != nil && first == nil {
			first = fmt.Errorf("%s: %w", node, err)
		}
	}
	return out, first
}

func (o *Opener) NodeMetricCatalog(_ context.Context, _ string, _ nodeexporter.Config, nodes []string) (nodeexporter.Catalog, error) {
	out := nodeexporter.Catalog{Metrics: []nodeexporter.MetricInfo{}, Collectors: []string{}}
	for _, node := range nodes {
		for _, tape := range o.Tapes {
			if body, ok := tape.NodeExporter[node]; ok {
				out.Available++
				if out.Sampled < nodeexporter.CatalogSampleLimit {
					if err := out.Add(strings.NewReader(body)); err != nil {
						out.Warning = err.Error()
					}
				}
				break
			}
		}
	}
	if out.Available == 0 {
		return out, fmt.Errorf("no ready node-exporter pods")
	}
	return out, nil
}
