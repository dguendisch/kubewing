package config

import (
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"

	"sigs.k8s.io/yaml"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
	"github.com/dguendisch/kubewing/internal/pipeline"
)

// ColumnsFile holds the column configurator's settings per resource type.
// Like history.yaml it is the app's and rewritten as a whole; it stays plain
// YAML to edit by hand or sync with dotfiles (edits apply on the next start).
const ColumnsFile = "columns.yaml"

// Columns mirrors columns.yaml.
type Columns struct {
	// Types by qualified resource (pods, deployments.apps).
	Types map[string]TypeView `json:"types"`
}

// TypeView is how a resource type's tables look.
type TypeView struct {
	// Columns are the shown columns in order (see pipeline.Column: a server
	// column by name, or a custom one); empty = the server's defaults.
	Columns []pipeline.Column `json:"columns,omitempty"`
	// Widths are the dragged column widths by column name; others keep their defaults.
	Widths map[string]int `json:"widths,omitempty"`
	// Titles are display names keyed by upper-cased column identity, independent
	// of visibility, ordering, widths and the column's data source.
	Titles map[string]string `json:"titles,omitempty"`
	// Metrics is where the usage columns (kubectl top) were when they were
	// turned off, Allocation the same for a node's requests/limits columns;
	// nil = right after NAME, in their built-in order. Turned on again,
	// they go back there.
	Metrics    *MetricsPlace `json:"metrics,omitempty"`
	Allocation *MetricsPlace `json:"allocation,omitempty"`
	// Changes is where the CHANGES column goes, as Match. It isn't in Columns
	// either (they'd no longer be the server's defaults with it): it's shown
	// while something is recorded, unless HideChanges (which starting a
	// recording resets).
	Changes     *MetricsPlace `json:"changes,omitempty"`
	HideChanges bool          `json:"hideChanges,omitempty"`
	// Match is where the full-YAML search's MATCH column was dragged to (its
	// After; Order unused); nil = right after NAME.
	Match *MetricsPlace `json:"match,omitempty"`
	// NodeExporter are custom metric definitions, including hidden columns.
	NodeExporter []nodeexporter.Column `json:"nodeExporter,omitempty"`
}

// MetricsPlace is where the metric columns were shown.
type MetricsPlace struct {
	// After: the shown column before them ("" = they were first).
	After string `json:"after"`
	// Order: the ones shown, in their order.
	Order []string `json:"order,omitempty"`
}

func (t TypeView) clone() TypeView {
	return TypeView{Columns: slices.Clone(t.Columns), Widths: maps.Clone(t.Widths), Titles: maps.Clone(t.Titles), Metrics: t.Metrics.clone(), Allocation: t.Allocation.clone(), Changes: t.Changes.clone(), HideChanges: t.HideChanges, Match: t.Match.clone(), NodeExporter: nodeexporter.CloneColumns(t.NodeExporter)}
}

func (m *MetricsPlace) clone() *MetricsPlace {
	if m == nil {
		return nil
	}
	return &MetricsPlace{After: m.After, Order: slices.Clone(m.Order)}
}

func (t TypeView) empty() bool {
	return len(t.Columns) == 0 && len(t.Widths) == 0 && len(t.Titles) == 0 && t.Metrics == nil && t.Allocation == nil && t.Changes == nil && !t.HideChanges && t.Match == nil && len(t.NodeExporter) == 0
}

// ColumnStore reads and writes dir/columns.yaml. dir "" keeps the settings
// in memory only (headless runs, tests).
type ColumnStore struct {
	dir string

	mu sync.Mutex
	c  Columns
}

// OpenColumns loads dir/columns.yaml; a missing or unreadable file is no
// settings, an invalid type's columns are dropped (its widths stay).
func OpenColumns(dir string) *ColumnStore {
	s := &ColumnStore{dir: dir, c: Columns{Types: map[string]TypeView{}}}
	if dir == "" {
		return s
	}
	b, err := os.ReadFile(filepath.Join(dir, ColumnsFile))
	if err != nil {
		return s
	}
	var c Columns
	if yaml.Unmarshal(b, &c) != nil {
		return s
	}
	for typ, tv := range c.Types {
		tv.Titles = columnTitles(tv.Titles)
		if nodeexporter.ValidateColumns(tv.NodeExporter) != nil {
			tv.NodeExporter = nil
		}
		p := pipeline.Pipeline{Source: pipeline.Source{Resource: typ}, Render: pipeline.Render{Columns: tv.Columns}}
		if p.Validate() != nil {
			tv.Columns = nil
		}
		if !tv.empty() {
			s.c.Types[typ] = tv
		}
	}
	return s
}

// All returns a copy of every type's settings.
func (s *ColumnStore) All() map[string]TypeView {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]TypeView, len(s.c.Types))
	for k, v := range s.c.Types {
		out[k] = v.clone()
	}
	return out
}

// Get returns a copy of a type's settings (zero = defaults).
func (s *ColumnStore) Get(typ string) TypeView {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.c.Types[typ].clone()
}

// SetColumns replaces a type's shown columns (nil = the defaults) and saves.
// The caller validates them.
func (s *ColumnStore) SetColumns(typ string, cols []pipeline.Column) error {
	return s.update(typ, func(t *TypeView) { t.Columns = slices.Clone(cols) })
}

// ColumnEdit is one column-dialog draft. Widths are independent and untouched.
type ColumnEdit struct {
	Columns      []pipeline.Column        `json:"columns"`
	NodeExporter []nodeexporter.Column    `json:"nodeExporter"`
	Titles       map[string]string        `json:"titles"`
	Places       map[string]*MetricsPlace `json:"places"`
	// Changes is what's saved of the CHANGES column; nil = unchanged.
	Changes *ChangesEdit `json:"changes,omitempty"`
}

// ChangesEdit is TypeView's Changes (After nil = right after NAME) and HideChanges.
type ChangesEdit struct {
	After *string `json:"after"`
	Hide  bool    `json:"hide"`
}

func (s *ColumnStore) SetEdit(typ string, edit ColumnEdit) error {
	return s.update(typ, func(t *TypeView) {
		t.Columns = slices.Clone(edit.Columns)
		t.NodeExporter = nodeexporter.CloneColumns(edit.NodeExporter)
		t.Titles = columnTitles(edit.Titles)
		for group, place := range edit.Places {
			*t.place(group) = place.clone()
		}
		if c := edit.Changes; c != nil {
			t.HideChanges, t.Changes = c.Hide, nil
			if c.After != nil {
				t.Changes = &MetricsPlace{After: *c.After}
			}
		}
	})
}

// Metric column groups (view.ColumnOption.Metric).
const (
	GroupUsage = "usage"
	GroupAlloc = "alloc"
)

// SetChanges sets where the CHANGES column goes (nil = right after NAME) and saves.
func (s *ColumnStore) SetChanges(typ string, m *MetricsPlace) error {
	return s.update(typ, func(t *TypeView) { t.Changes = m.clone() })
}

// SetHideChanges sets whether the CHANGES column stays hidden while
// something is recorded, and saves.
func (s *ColumnStore) SetHideChanges(typ string, hide bool) error {
	return s.update(typ, func(t *TypeView) { t.HideChanges = hide })
}

// SetMetrics sets where a group's metric columns go when turned on (nil =
// right after NAME) and saves.
func (s *ColumnStore) SetMetrics(typ, group string, m *MetricsPlace) error {
	return s.update(typ, func(t *TypeView) { *t.place(group) = m })
}

// SetMatch sets where the MATCH column goes (nil = right after NAME) and saves.
func (s *ColumnStore) SetMatch(typ string, m *MetricsPlace) error {
	return s.update(typ, func(t *TypeView) { t.Match = m.clone() })
}

// place is a group's saved place.
func (t *TypeView) place(group string) **MetricsPlace {
	if group == GroupAlloc {
		return &t.Allocation
	}
	return &t.Metrics
}

// Place returns a group's saved place (nil = none).
func (t TypeView) Place(group string) *MetricsPlace { return *t.place(group) }

// SetWidths replaces a type's column widths (nil = the defaults) and saves.
func (s *ColumnStore) SetWidths(typ string, widths map[string]int) error {
	return s.update(typ, func(t *TypeView) { t.Widths = maps.Clone(widths) })
}

// SetTitles replaces a type's display names (nil = original names) and saves.
func (s *ColumnStore) SetTitles(typ string, titles map[string]string) error {
	return s.update(typ, func(t *TypeView) { t.Titles = columnTitles(titles) })
}

func columnTitles(titles map[string]string) map[string]string {
	var out map[string]string
	for name, title := range titles {
		if title = strings.TrimSpace(title); name != "" && title != "" && title != name {
			if out == nil {
				out = map[string]string{}
			}
			out[strings.ToUpper(name)] = title
		}
	}
	return out
}

func (s *ColumnStore) update(typ string, f func(*TypeView)) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.c.Types[typ].clone()
	f(&t)
	if len(t.Widths) == 0 {
		t.Widths = nil
	}
	next := Columns{Types: maps.Clone(s.c.Types)}
	if t.empty() {
		delete(next.Types, typ)
	} else {
		next.Types[typ] = t
	}
	if err := writeAtomic(s.dir, ColumnsFile, "# Written by kubewing (columns and their widths per resource type, set in the column dialog).\n", next); err != nil {
		return err
	}
	s.c = next
	return nil
}
