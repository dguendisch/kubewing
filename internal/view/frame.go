package view

import "github.com/dguendisch/kubewing/internal/nodeexporter"

// Frame is the unit pushed over the bridge. It only ever describes the
// requested viewport window; full objects are never included.
//
// Client contract:
//   - A frame carrying Columns invalidates all cached rows.
//   - Order lists the row keys of the window [Offset, Offset+len(Order)).
//     Cached rows whose key is not in Order may be dropped.
//   - Rows contains every row in Order whose content the client does not
//     have yet (new to the window, or changed since last sent).
type Frame struct {
	Seq     uint64       `json:"seq"`
	Columns []ColumnInfo `json:"columns,omitempty"`
	Total   int          `json:"total"`
	Offset  int          `json:"offset"`
	Order   []string     `json:"order"`
	Rows    []RowData    `json:"rows,omitempty"`
	Status  *Status      `json:"status,omitempty"`
}

// ColumnInfo describes a rendered column.
type ColumnInfo struct {
	Name string `json:"name"`
	// Type is "", "number", "bytes", "age" (cell holds an RFC3339
	// timestamp the frontend renders relative to its own clock) or
	// "restarts" (a pod's "3 (<RFC3339>)", the timestamp rendered alike).
	Type string `json:"type,omitempty"`
	// Source of a custom or node-exporter column, shown on header hover.
	Path         string               `json:"path,omitempty"`
	Expr         string               `json:"expr,omitempty"`
	NodeExporter *nodeexporter.Column `json:"nodeExporter,omitempty"`
	// Find: the MATCH column of a find stage, where the row's object hit
	// (not a column of the resource: it can't be configured)
	Find bool `json:"find,omitempty"`
	// Changes: the CHANGES column (see changes.go); its rows carry Activity
	Changes bool `json:"changes,omitempty"`
}

// Mark is a row-level diff marker.
type Mark string

const (
	MarkNone    Mark = ""
	MarkAdded   Mark = "added"
	MarkDeleted Mark = "deleted"
)

// RowData is one rendered row.
type RowData struct {
	Key   string   `json:"key"`
	Cells []string `json:"cells"`
	// Tooltips holds extra cell details by column index, only where available.
	Tooltips map[int]string `json:"tooltips,omitempty"`
	Mark     Mark           `json:"mark,omitempty"`
	// Changed lists column indices whose cell changed recently.
	Changed []int `json:"changed,omitempty"`
	// Hidden marks a recent change outside the displayed columns.
	Hidden bool `json:"hidden,omitempty"`
	// Activity is when the row's object changed over the recording, for the
	// CHANGES column: equal time spans, each 0 (no update) to activityMax.
	Activity []int `json:"activity,omitempty"`
	// Marked: the row is marked for an action on many rows (View.Mark).
	Marked bool `json:"marked,omitempty"`
}

// Status summarizes the source and pipeline state of a view.
type Status struct {
	Synced  bool   `json:"synced"`
	Objects int    `json:"objects"`
	Error   string `json:"error,omitempty"`
	// Loading: an initial list or reload is active, even if cached rows exist.
	Loading bool `json:"loading,omitempty"`
	// FilterErrors counts objects the filter failed on (other than a
	// missing field); FilterError is one of the messages.
	FilterErrors int    `json:"filterErrors,omitempty"`
	FilterError  string `json:"filterError,omitempty"`
	// Recording: the source records history (all its splits), so the
	// detail diff steps through versions
	Recording bool `json:"recording,omitempty"`
	// KeptFrom..KeptTo: recording is off, but what was recorded then is kept
	// (RFC 3339)
	KeptFrom string `json:"keptFrom,omitempty"`
	KeptTo   string `json:"keptTo,omitempty"`
	// At: the pane shows the past, as of this moment (RFC 3339; "" = live);
	// Behind: live changes of the pane's rows since it went there
	At     string `json:"at,omitempty"`
	Behind int    `json:"behind,omitempty"`
	// MetricsError: the pane shows metric columns but there is no usage
	// (no metrics-server, forbidden, unreachable)
	MetricsError string `json:"metricsError,omitempty"`
	// AllocLoading: the pane shows a node's requests/limits columns and
	// their pods are still being listed; AllocError: they can't be
	AllocLoading bool   `json:"allocLoading,omitempty"`
	AllocError   string `json:"allocError,omitempty"`
	// Loaded/LoadTotal: the active list's progress, objects so far of the
	// total (both 0 once finished, or while the API server doesn't say: a
	// filtered list, before its first page, a list of a single page)
	Loaded    int `json:"loaded,omitempty"`
	LoadTotal int `json:"loadTotal,omitempty"`
	// Snapshot: the source is listed once, not watched (a namespace's
	// snapshot); ListedAt is when the last listing finished (RFC 3339; ""
	// while the first runs), Listing/ListTypes the progress of one running
	// (Listing < ListTypes), Skipped the types the last one couldn't list
	// (Listing(): which and why).
	Snapshot  bool   `json:"snapshot,omitempty"`
	ListedAt  string `json:"listedAt,omitempty"`
	Listing   int    `json:"listing,omitempty"`
	ListTypes int    `json:"listTypes,omitempty"`
	Skipped   int    `json:"skipped,omitempty"`
	// Marked counts the rows marked for an action on many rows.
	Marked int `json:"marked,omitempty"`
	// Healthy says what hiding healthy objects hides on this pane ("pods
	// that are Running …", the health rule's title); "" = no rule for the
	// kind, so nothing would be hidden.
	Healthy string `json:"healthy,omitempty"`
}
