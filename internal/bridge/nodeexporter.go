package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/view"
)

// NodeExporterCatalog samples exporter metadata only when the editor asks.
// The request is bounded independently of the background metric feeds.
func (s *Service) NodeExporterCatalog(ctx context.Context, paneID string) (nodeexporter.Catalog, error) {
	pn, err := s.pane(paneID)
	if err != nil {
		return nodeexporter.Catalog{}, err
	}
	pn.mu.Lock()
	allowed := pn.res.Kind == "Node" && pn.res.GVR.Group == "" && !pn.closed
	nodes := pn.view.NodeNames()
	cluster := pn.p.Source.Cluster
	pn.mu.Unlock()
	if !allowed {
		return nodeexporter.Catalog{}, fmt.Errorf("node-exporter metrics are for nodes")
	}
	if len(nodes) == 0 {
		return nodeexporter.Catalog{}, fmt.Errorf("no nodes loaded for metric completion")
	}
	m, ok := s.opts.Actor.(source.NodeMetricCatalog)
	if !ok {
		return nodeexporter.Catalog{}, fmt.Errorf("node-exporter metric completion unavailable")
	}
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	return m.NodeMetricCatalog(ctx, cluster, s.Config().Config.Metrics.NodeExporter, nodes)
}

// wakeExporter runs after source events and column changes. Only a changed
// node/column set triggers an early scrape; ordinary object churn does not.
func (s *Service) wakeExporter(pn *pane) {
	pn.mu.Lock()
	f := pn.metrics.exporter
	pn.mu.Unlock()
	if f != nil {
		select {
		case f.wake <- struct{}{}:
		default:
		}
	}
}

func (s *Service) exporterRequest(f *feed) ([]string, []nodeexporter.Column) {
	f.mu.Lock()
	panes := slices.Collect(maps.Keys(f.panes))
	f.mu.Unlock()
	nodes := map[string]bool{}
	cols := map[string]nodeexporter.Column{}
	for _, pn := range panes {
		pn.mu.Lock()
		if !pn.closed && pn.metrics.exporter == f {
			ns, cs := pn.view.NodeExporterRequest()
			for _, n := range ns {
				nodes[n] = true
			}
			for _, c := range cs {
				cols[strings.ToUpper(c.Name)] = c
			}
		}
		pn.mu.Unlock()
	}
	var columns []nodeexporter.Column
	for _, name := range slices.Sorted(maps.Keys(cols)) {
		columns = append(columns, cols[name])
	}
	return slices.Sorted(maps.Keys(nodes)), columns
}

func (s *Service) pollExporter(ctx context.Context, f *feed) {
	interval, _ := time.ParseDuration(f.exporter.Interval)
	if s.opts.MetricsInterval > 0 {
		interval = s.opts.MetricsInterval
	}
	tick := time.NewTicker(interval)
	defer tick.Stop()
	last := ""
	for {
		force := false
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			force = true
		case <-f.wake:
		}
		nodes, cols := s.exporterRequest(f)
		b, _ := json.Marshal(struct {
			Nodes   []string
			Columns []nodeexporter.Column
		}{nodes, cols})
		if !force && string(b) == last {
			continue
		}
		last = string(b)
		if len(nodes) == 0 || len(cols) == 0 {
			s.publishMetrics(f, view.Metrics{})
			continue
		}
		data := view.Metrics{}
		if m, ok := s.opts.Actor.(source.NodeMetrics); ok {
			var err error
			data.Exporter, err = m.NodeMetrics(ctx, f.k.key.Cluster, f.exporter, nodes, cols)
			if err != nil {
				data.ExporterErr = "node-exporter: " + firstLine(err.Error())
			}
		} else {
			data.ExporterErr = "node-exporter: metrics unavailable"
		}
		if ctx.Err() != nil {
			return
		}
		s.publishMetrics(f, data)
	}
}

// setNodeExporter applies source and catalog edits to open panes. A feed key
// includes the settings, so no pane can reuse samples of an old definition.
func (s *Service) setNodeExporter(cfg nodeexporter.Config) {
	s.mu.Lock()
	panes := slices.Collect(maps.Values(s.panes))
	s.mu.Unlock()
	for _, pn := range panes {
		if pn.res.Kind != "Node" || pn.res.GVR.Group != "" {
			continue
		}
		s.setFeed(pn, exporterFeed, false)
		pn.mu.Lock()
		pn.view.SetNodeExporter(cfg.Columns)
		pn.mu.Unlock()
		s.syncMetrics(pn)
		pn.poke()
	}
}
