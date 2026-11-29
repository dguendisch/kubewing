package nodeexporter

import (
	"io"
	"maps"
	"slices"
	"strings"

	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"
)

// Catalog is a bounded sample for completion, not a cluster-wide guarantee
// that every node exports every metric or label value.
type Catalog struct {
	Metrics    []MetricInfo `json:"metrics"`
	Collectors []string     `json:"collectors"`
	Sampled    int          `json:"sampled"`
	Available  int          `json:"available"`
	Truncated  bool         `json:"truncated,omitempty"`
	Warning    string       `json:"warning,omitempty"`
}

type MetricInfo struct {
	Name   string              `json:"name"`
	Help   string              `json:"help,omitempty"`
	Type   string              `json:"type"`
	Labels map[string][]string `json:"labels,omitempty"`
}

const CatalogSampleLimit = 3

// Add merges one full scrape. Only scalar families can become columns.
func (c *Catalog) Add(r io.Reader) error {
	p := expfmt.NewTextParser(model.LegacyValidation)
	families, err := p.TextToMetricFamilies(r)
	if err != nil {
		return err
	}
	byName := map[string]MetricInfo{}
	for _, m := range c.Metrics {
		byName[m.Name] = m
	}
	for _, name := range slices.Sorted(maps.Keys(families)) {
		family := families[name]
		typ := strings.ToLower(family.GetType().String())
		if typ != "gauge" && typ != "counter" && typ != "untyped" {
			continue
		}
		m, exists := byName[name]
		if !exists {
			if len(byName) >= 4096 {
				c.Truncated = true
				continue
			}
			help := []rune(family.GetHelp())
			if len(help) > 1024 {
				help = help[:1024]
				c.Truncated = true
			}
			m = MetricInfo{Name: name, Help: string(help), Type: typ, Labels: map[string][]string{}}
		}
		for _, sample := range family.GetMetric() {
			for _, label := range sample.GetLabel() {
				key, value := label.GetName(), label.GetValue()
				if name == "node_scrape_collector_success" && key == "collector" && !slices.Contains(c.Collectors, value) {
					if len(c.Collectors) < 128 {
						c.Collectors = append(c.Collectors, value)
					} else {
						c.Truncated = true
					}
				}
				if _, ok := m.Labels[key]; !ok && len(m.Labels) >= 64 {
					c.Truncated = true
					continue
				}
				if slices.Contains(m.Labels[key], value) {
					continue
				}
				if len(m.Labels[key]) >= 64 {
					c.Truncated = true
					continue
				}
				m.Labels[key] = append(m.Labels[key], value)
			}
		}
		byName[name] = m
	}
	c.Metrics = []MetricInfo{}
	for _, name := range slices.Sorted(maps.Keys(byName)) {
		m := byName[name]
		for _, values := range m.Labels {
			slices.Sort(values)
		}
		c.Metrics = append(c.Metrics, m)
	}
	slices.Sort(c.Collectors)
	c.Sampled++
	return nil
}
