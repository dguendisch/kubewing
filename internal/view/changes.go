package view

import (
	"fmt"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/pipeline"
)

// The CHANGES column: how many updates of each object the source's history
// keeps, with when they came (RowData.Activity) and which fields they
// changed (the cell's tooltip). It isn't one of the resource's columns: like
// MATCH, setColumns puts it in, while something is recorded and unless it's
// hidden. The column dialog lists it always; its place is saved apart. It's about the object, not part of it, so
// like a metric it's never diffed. In the past it still counts the whole
// recording: a sort by it doesn't move the rows with every step.

// ChangesColumn is the column's name.
const ChangesColumn = "CHANGES"

const (
	activitySpans = 10
	activityMax   = 8
	// changesEvery is how often counts, spans and tooltips are read again; a
	// row's own count follows its updates at once.
	changesEvery = time.Second
	// maxFieldCounts bounds the tooltip's fields.
	maxFieldCounts = 10
)

type changesState struct {
	synced    time.Time
	recording bool
	stopped   time.Time
	// from..to is the recorded span, which every row's activity divides
	from, to time.Time
	// gen counts the syncs; rows caches the visible rows' activity
	gen  int
	rows map[string]activity
}

type activity struct {
	gen         int
	first, last int
	from, to    time.Time
	stopped     time.Time
	levels      []int
	tip         string
}

var changesColumn = colSpec{
	info:    ColumnInfo{Name: ChangesColumn, Type: string(pipeline.TypeNumber), Changes: true},
	numeric: true, timeDerived: true, cellIndex: -1, changes: true,
}

// canCount: the source can record, and the resource has no column of the
// name CHANGES itself.
func (v *View) canCount() bool {
	return v.opts.History != nil && !hasColumn(v.availableColumns(v.serverDefs), ChangesColumn)
}

func hasColumn(cols []colSpec, name string) bool {
	return slices.ContainsFunc(cols, func(c colSpec) bool { return strings.EqualFold(c.info.Name, name) })
}

// SetShowChanges shows the CHANGES column while something is recorded, or hides it.
func (v *View) SetShowChanges(show bool) {
	if v.opts.ShowChanges != show {
		v.opts.ShowChanges = show
		v.placeChanges()
	}
}

// SetChangesAfter moves the CHANGES column after another one (see Options.ChangesAfter).
func (v *View) SetChangesAfter(after *string) {
	if after != nil {
		a := *after
		after = &a
	}
	v.opts.ChangesAfter = after
	v.placeChanges()
}

// followRecording lets the CHANGES column come and go with the recording.
func (v *View) followRecording() {
	if has := v.hasHistory(); has != v.recorded {
		v.recorded = has
		v.placeChanges()
	}
}

// placeChanges puts the CHANGES column in, out, or elsewhere, if there's
// something to do.
func (v *View) placeChanges() {
	if v.changesCol() >= 0 || (v.recorded && v.opts.ShowChanges) {
		v.setColumns(v.cols)
		v.markStep()
	}
}

// hasHistory: something is recorded, still or since it stopped.
func (v *View) hasHistory() bool {
	if v.opts.History == nil {
		return false
	}
	_, ok := v.opts.History.Span()
	return ok
}

func (v *View) changesCol() int {
	return slices.IndexFunc(v.cols, func(c colSpec) bool { return c.changes })
}

// changesCell is a row's number of updates; "" = not recorded.
func (v *View) changesCell(key string) string {
	first, last := v.opts.History.Range(key)
	if last == 0 {
		return ""
	}
	return strconv.Itoa(last - first)
}

// syncChanges reads the counts again while the column is shown, at most
// every changesEvery: they also change without an update of the row
// (recording switched, old versions dropped). In the past the rows keep
// theirs, so they hold still.
func (v *View) syncChanges(now time.Time) {
	col := v.changesCol()
	if col < 0 {
		v.changes = changesState{}
		return
	}
	st := &v.changes
	recording := v.opts.History.Recording()
	stopped, _ := v.stopped()
	if since := now.Sub(st.synced); st.gen > 0 && recording == st.recording && stopped.Equal(st.stopped) && since >= 0 && since < changesEvery {
		return
	}
	sp, _ := v.opts.History.Span()
	st.synced, st.recording, st.stopped, st.from, st.to = now, recording, stopped, sp.Horizon, sp.Newest
	st.gen++
	// only the visible rows' activity is worth keeping
	for k := range st.rows {
		if _, ok := v.sent[k]; !ok {
			delete(st.rows, k)
		}
	}
	if !v.at.IsZero() {
		return
	}
	counts := v.opts.History.Counts()
	for _, e := range v.entries {
		cell := ""
		if n, ok := counts[e.key]; ok {
			cell = strconv.Itoa(n)
		}
		if col >= len(e.cells) || e.cells[col] == cell {
			continue
		}
		// cells are shared with sent frames' rows: copy before writing
		e.cells = slices.Clone(e.cells)
		e.cells[col], e.nums[col] = cell, math.NaN()
		if f, ok := numericValue(cell); ok {
			e.nums[col] = f
		}
		v.sorted = nil
	}
}

// activity is when a visible row changed, and how often which field did.
func (v *View) activity(key string) activity {
	st := &v.changes
	c, ok := st.rows[key]
	if ok && c.gen == st.gen {
		return c
	}
	first, last := v.opts.History.Range(key)
	if ok && c.first == first && c.last == last && c.from.Equal(st.from) && c.to.Equal(st.to) && c.stopped.Equal(st.stopped) {
		c.gen = st.gen
	} else {
		c = activity{gen: st.gen, first: first, last: last, from: st.from, to: st.to, stopped: st.stopped}
		if last > 0 {
			var most int
			c.levels, most = activityLevels(v.opts.History.Updates(key), st.from, st.to)
			c.tip = v.changesTip(key, last-first, most)
		}
	}
	if st.rows == nil {
		st.rows = map[string]activity{}
	}
	st.rows[key] = c
	return c
}

// activityLevels divides from..to into activitySpans and scales the updates
// in each to 1..activityMax of the busiest, which had most (0: none); nil
// without updates.
func activityLevels(at []time.Time, from, to time.Time) (levels []int, most int) {
	if len(at) == 0 {
		return nil, 0
	}
	n := make([]int, activitySpans)
	span := to.Sub(from)
	for _, t := range at {
		i := activitySpans - 1
		if span > 0 {
			i = int(float64(t.Sub(from)) / float64(span) * activitySpans)
		}
		n[max(0, min(i, activitySpans-1))]++
	}
	most = slices.Max(n)
	for i, x := range n {
		n[i] = (x*activityMax + most - 1) / most
	}
	return n, most
}

func (v *View) changesTip(key string, n, most int) string {
	st := &v.changes
	since := "since " + st.from.Local().Format("15:04:05")
	if !st.stopped.IsZero() {
		since = "from " + st.from.Local().Format("15:04:05") + " to " + st.stopped.Local().Format("15:04:05")
	}
	if n == 0 {
		return "no changes " + since
	}
	lines := []string{fmt.Sprintf("%d %s %s", n, plural(n, "change"), since)}
	if span := st.to.Sub(st.from) / activitySpans; span >= time.Second {
		// what a full bar stands for: each row's bars are scaled to its own busiest span
		lines = append(lines, fmt.Sprintf("tallest bar: %d in %s", most, span.Round(time.Second)))
	}
	fields := v.opts.History.FieldCounts(key)
	for _, f := range fields[:min(len(fields), maxFieldCounts)] {
		path := f.Path
		if path == "" {
			path = "(only table columns)"
		}
		lines = append(lines, fmt.Sprintf("%d× %s", f.N, path))
	}
	if more := len(fields) - maxFieldCounts; more > 0 {
		lines = append(lines, fmt.Sprintf("+%d more %s", more, plural(more, "field")))
	}
	return strings.Join(lines, "\n")
}

func plural(n int, s string) string {
	if n == 1 {
		return s
	}
	return s + "s"
}
