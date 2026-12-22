package view

import (
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/fieldpath"
	"github.com/dguendisch/kubewing/internal/history"
)

// StepInfo describes the change a pane shows in the past, for the timeline:
// one row of it in full (the first one displayed), the others counted.
type StepInfo struct {
	// At is when it happened: the moment shown, or before it (between changes).
	At string `json:"at"`
	// Rows is how many of the pane's rows changed then.
	Rows int `json:"rows"`
	// Key, Namespace and Name are the row described; Row its position in the
	// display order, -1 if the filter hides it at this moment.
	Key       string `json:"key"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	Row       int    `json:"row"`
	// What is "added", "deleted" or "changed".
	What string `json:"what"`
	// Changes are the fields that changed as `path: old → new`, the telling
	// ones first, at most maxStepChanges of Fields. If none did, the server's
	// table columns that changed, as `NODE column: old → new`.
	Changes []string `json:"changes,omitempty"`
	Fields  int      `json:"fields,omitempty"`
}

const (
	maxStepChanges = 12
	// maxChangeText bounds one change's text (a whole spec added), in runes.
	maxChangeText = 300
)

// markStep marks what the change shown did: the newest change of the pane's
// rows at or before the moment. Compared is each object's version then with
// its own version before, not with what the pane showed before, so the marks
// don't depend on the way there. An object deleted then shows as deleted.
// It replaces the marks it set before; live, it does nothing.
func (v *View) markStep() {
	if v.at.IsZero() {
		return
	}
	for _, k := range v.stepped {
		e, ok := v.entries[k]
		switch {
		case !ok:
		case !e.deletedAt.IsZero():
			delete(v.entries, k)
		default:
			e.addedAt, e.hiddenAt = time.Time{}, time.Time{}
			clear(e.changedAt)
		}
	}
	v.step, v.stepped, v.sorted = nil, nil, nil

	sp, ok := v.opts.History.Span()
	if !ok {
		return
	}
	keep := v.keep()
	ch := v.opts.History.Changes(sp.Horizon, v.at, keep)
	if len(ch) == 0 {
		return
	}
	at := ch[len(ch)-1]
	var kept []history.Event
	for _, ev := range v.opts.History.ChangedAt(at) {
		if keep(ev.Key) {
			kept = append(kept, ev)
			v.markEvent(ev)
		}
	}
	v.step = v.stepInfo(at, kept)
}

func (v *View) markEvent(ev history.Event) {
	if ev.Deleted {
		e := v.pastEntry(ev.Key, ev.Cur)
		e.deletedAt = v.at // before rendering: a deleted row's filter errors don't count
		v.render(e)
		if e.match {
			v.entries[ev.Key] = e
			v.stepped = append(v.stepped, ev.Key)
		}
		return
	}
	e, ok := v.entries[ev.Key]
	if !ok {
		return
	}
	v.stepped = append(v.stepped, ev.Key)
	if ev.Prev == nil {
		e.addedAt = v.at
		return
	}
	before := v.pastEntry(ev.Key, *ev.Prev)
	before.deletedAt = v.at // not a row: its filter errors don't count
	v.render(before)
	visible := false
	for i, c := range v.cols {
		if !c.timeDerived && before.cells[i] != e.cells[i] {
			e.changedAt[i] = v.at
			visible = true
		}
	}
	if !visible {
		e.hiddenAt = v.at
	}
}

func (v *View) stepInfo(at time.Time, evs []history.Event) *StepInfo {
	if len(evs) == 0 {
		return nil
	}
	byKey := make(map[string]history.Event, len(evs))
	for _, ev := range evs {
		byKey[ev.Key] = ev
	}
	ev, asked := byKey[v.about]
	row := slices.IndexFunc(v.rows(), func(e *entry) bool {
		_, ok := byKey[e.key]
		return ok && (!asked || e.key == v.about)
	})
	switch {
	case asked:
	case row >= 0:
		ev = byKey[v.rows()[row].key]
	default:
		// all hidden by the filter at this moment (it shows them at another)
		ev = slices.MinFunc(evs, func(a, b history.Event) int { return strings.Compare(a.Key, b.Key) })
	}
	si := &StepInfo{
		At: rfc(at), Rows: len(evs), Key: ev.Key, Row: row,
		Namespace: ev.Cur.Object.GetNamespace(), Name: ev.Cur.Object.GetName(),
	}
	switch {
	case ev.Deleted:
		si.What = "deleted"
	case ev.Prev == nil:
		si.What = "added"
	default:
		si.What = "changed"
		si.Changes, si.Fields = v.changeTexts(ev.Cur.Changes, ev.Prev.Cells, ev.Cur.Cells, maxStepChanges)
	}
	return si
}

// changeTexts are an update's changes in words, the telling ones first, at
// most limit of the n there are; without a changed field, the table columns'.
func (v *View) changeTexts(changes []fieldpath.Change, before, after []any, limit int) (out []string, n int) {
	if len(changes) == 0 {
		out = v.cellChanges(before, after)
		return out[:min(limit, len(out))], len(out)
	}
	for _, c := range telling(changes)[:min(limit, len(changes))] {
		out = append(out, shorten(c.String()))
	}
	return out, len(changes)
}

// cellChanges are the server's table columns that differ, shown or not: a
// version without a changed field comes from a column that shows something
// the noise rules ignore.
func (v *View) cellChanges(before, after []any) []string {
	var out []string
	for i, d := range v.serverDefs {
		if i < len(before) && i < len(after) && !history.SameCell(before[i], after[i]) {
			out = append(out, shorten(fmt.Sprintf("%s column: %s → %s", strings.ToUpper(d.Name), format(before[i], ""), format(after[i], ""))))
		}
	}
	return out
}

// telling orders changes so those that say something come first:
// timestamps and generations move along with every other change.
func telling(in []fieldpath.Change) []fieldpath.Change {
	out := slices.Clone(in)
	slices.SortStableFunc(out, func(a, b fieldpath.Change) int { return bookkeeping(a.Path) - bookkeeping(b.Path) })
	return out
}

func bookkeeping(p fieldpath.Path) int {
	if len(p) == 0 {
		return 0
	}
	k := p[len(p)-1].Key
	if k == "generation" || k == "observedGeneration" || strings.HasSuffix(k, "Time") || strings.HasSuffix(k, "Timestamp") {
		return 1
	}
	return 0
}

func shorten(s string) string {
	if r := []rune(s); len(r) > maxChangeText {
		return string(r[:maxChangeText]) + "…"
	}
	return s
}
