package bridge

import (
	"fmt"
	"reflect"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/view"
)

// ColumnsEvent is emitted with all types' column settings
// (map[string]config.TypeView) whenever one changes.
const ColumnsEvent = "kw:columns"

// ColumnChoices lists a pane's columns for the column dialog: the shown
// ones in order, then the server columns not shown (-o wide ones too), and
// which ones the server shows by default.
func (s *Service) ColumnChoices(paneID string) (view.ColumnChoices, error) {
	pn, err := s.pane(paneID)
	if err != nil {
		return view.ColumnChoices{}, err
	}
	pn.mu.Lock()
	defer pn.mu.Unlock()
	return pn.view.ColumnChoices(), nil
}

// ColumnConfigs returns every resource type's column settings.
func (s *Service) ColumnConfigs() map[string]config.TypeView { return s.opts.Columns.All() }

// SaveColumns commits one complete dialog draft. Definitions are kept even
// when hidden, and validation/disk failures leave open panes unchanged.
func (s *Service) SaveColumns(typ string, edit config.ColumnEdit) error {
	r := pipeline.Render{Columns: edit.Columns}
	p := pipeline.Pipeline{Source: pipeline.Source{Resource: typ}, Render: r}
	if err := p.Validate(); err != nil {
		return err
	}
	if err := nodeexporter.ValidateColumns(edit.NodeExporter); err != nil {
		return err
	}
	for group := range edit.Places {
		if group != config.GroupUsage && group != config.GroupAlloc {
			return fmt.Errorf("unknown metric group %q", group)
		}
	}
	s.mu.Lock()
	var panes []*pane
	for _, pn := range s.panes {
		if pn.typ == typ {
			panes = append(panes, pn)
		}
	}
	s.mu.Unlock()
	if len(edit.NodeExporter) > 0 {
		allowed := typ == "nodes"
		for _, pn := range panes {
			allowed = pn.res.Kind == "Node" && pn.res.GVR.Group == ""
			if !allowed {
				break
			}
		}
		if !allowed {
			return fmt.Errorf("node-exporter columns are for nodes")
		}
	}
	// A scratch view checks expressions even when the type has no open pane.
	opts := view.Options{NodeExporter: s.Config().Config.Metrics.NodeExporter.Defaults().Columns}
	if typ == "nodes" {
		opts.Kind = "Node"
	}
	check, err := view.New(pipeline.Pipeline{Source: p.Source}, opts)
	if err != nil {
		return err
	}
	if err = check.CheckColumnEdit(r, edit.NodeExporter); err != nil {
		return err
	}
	for _, pn := range panes {
		pn.mu.Lock()
		err = pn.view.CheckColumnEdit(r, edit.NodeExporter)
		pn.mu.Unlock()
		if err != nil {
			return err
		}
	}
	changed := !reflect.DeepEqual(s.opts.Columns.Get(typ).NodeExporter, edit.NodeExporter)
	if err := s.opts.Columns.SetEdit(typ, edit); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	for _, pn := range panes {
		if changed {
			s.setFeed(pn, exporterFeed, false)
		}
		pn.mu.Lock()
		if changed {
			pn.view.SetCustomNodeExporter(edit.NodeExporter)
		}
		if !pn.explicit {
			if c := edit.Changes; c != nil {
				pn.view.SetShowChanges(!c.Hide)
				pn.view.SetChangesAfter(c.After)
			}
			_ = pn.view.SetRender(r)
			pn.p.Render = r
		}
		pn.mu.Unlock()
		s.syncMetrics(pn)
		pn.poke()
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetTypeColumns sets a resource type's shown columns (nil = the server's
// defaults): saved, and applied to its open panes (except those opened
// with their own columns). An invalid column is refused before anything
// changes.
func (s *Service) SetTypeColumns(typ string, cols []pipeline.Column) error {
	r := pipeline.Render{Columns: cols}
	if err := (&pipeline.Pipeline{Source: pipeline.Source{Resource: typ}, Render: r}).Validate(); err != nil {
		return err
	}
	panes := s.typePanes(typ)
	// compile on one pane first: a bad expression changes nothing
	if len(panes) > 0 {
		pn := panes[0]
		pn.mu.Lock()
		err := pn.view.SetRender(r)
		if err == nil {
			pn.p.Render = r
		}
		pn.mu.Unlock()
		if err != nil {
			return err
		}
	}
	if err := s.opts.Columns.SetColumns(typ, cols); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	for i, pn := range panes {
		if i > 0 {
			pn.mu.Lock()
			if pn.view.SetRender(r) == nil {
				pn.p.Render = r
			}
			pn.mu.Unlock()
		}
		s.syncMetrics(pn)
		pn.poke()
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetTypeMetrics turns a group of a type's metric columns ("usage",
// "alloc") on or off, as columns (see SetTypeColumns), and saves where they
// were (nil = right after NAME): turned on again, they go back there. Both
// are sent with ColumnsEvent at once.
func (s *Service) SetTypeMetrics(typ, group string, cols []pipeline.Column, place *config.MetricsPlace) error {
	if group != config.GroupUsage && group != config.GroupAlloc {
		return fmt.Errorf("unknown metric column group %q", group)
	}
	prev := s.opts.Columns.Get(typ).Place(group)
	if err := s.opts.Columns.SetMetrics(typ, group, place); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	if err := s.SetTypeColumns(typ, cols); err != nil {
		_ = s.opts.Columns.SetMetrics(typ, group, prev)
		return err
	}
	return nil
}

// SetTypeChanges shows or hides a type's CHANGES column, which is there only
// while something is recorded: saved, and applied to its open panes.
func (s *Service) SetTypeChanges(typ string, show bool) error {
	if s.opts.Columns.Get(typ).HideChanges == !show {
		return nil
	}
	if err := s.opts.Columns.SetHideChanges(typ, !show); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	for _, pn := range s.typePanes(typ) {
		pn.mu.Lock()
		pn.view.SetShowChanges(show)
		pn.mu.Unlock()
		pn.poke()
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetTypeChangesPlace saves where a type's CHANGES column goes, as
// SetTypeMatch does for MATCH.
func (s *Service) SetTypeChangesPlace(typ string, after *string) error {
	var place *config.MetricsPlace
	if after != nil {
		place = &config.MetricsPlace{After: *after}
	}
	if err := s.opts.Columns.SetChanges(typ, place); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	for _, pn := range s.typePanes(typ) {
		pn.mu.Lock()
		pn.view.SetChangesAfter(after)
		pn.mu.Unlock()
		pn.poke()
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetTypeMatch saves where a type's MATCH column (the full-YAML search's)
// goes: after the shown column after ("" = first); nil = right after NAME.
// Its open panes move it there.
func (s *Service) SetTypeMatch(typ string, after *string) error {
	var place *config.MetricsPlace
	if after != nil {
		place = &config.MetricsPlace{After: *after}
	}
	if err := s.opts.Columns.SetMatch(typ, place); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	for _, pn := range s.typePanes(typ) {
		pn.mu.Lock()
		pn.view.SetFindAfter(after)
		pn.mu.Unlock()
		pn.poke()
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetColumnWidths sets a resource type's dragged column widths by column
// name (nil = the defaults), saved and sent to all clients.
func (s *Service) SetColumnWidths(typ string, widths map[string]int) error {
	if err := s.opts.Columns.SetWidths(typ, widths); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// SetColumnTitles saves a resource type's display names (nil = originals).
// Like widths, these are frontend presentation settings; column identities
// and the view's sorting, rendering and diff state stay intact.
func (s *Service) SetColumnTitles(typ string, titles map[string]string) error {
	if err := s.opts.Columns.SetTitles(typ, titles); err != nil {
		return fmt.Errorf("save %s: %w", config.ColumnsFile, err)
	}
	s.emit.Emit(ColumnsEvent, s.opts.Columns.All())
	return nil
}

// typePanes are the open panes of a type that follow its column settings.
func (s *Service) typePanes(typ string) []*pane {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []*pane
	for _, pn := range s.panes {
		if pn.typ == typ && !pn.explicit {
			out = append(out, pn)
		}
	}
	return out
}
