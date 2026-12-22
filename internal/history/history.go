// Package history keeps the recent versions of normalized objects: the
// newest one per key, plus field-path changes to step back from it. One
// Store belongs to one shared watch; it is not safe for concurrent use (the
// owner serializes calls).
//
// The limit is global, so the history reaches back equally far for every
// object (time-travel shows the whole table at one moment): past the memory
// budget the oldest changes go first, across all objects. Horizon is from
// when on the store is complete.
package history

import (
	"encoding/json"
	"sort"
	"strings"
	"sync/atomic"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/fieldpath"
	"github.com/dguendisch/kubewing/internal/humantime"
)

// DefaultBudget is a store's memory budget unless configured.
const DefaultBudget = 512 << 20

// Limits bound a store.
type Limits struct {
	// Budget: estimated bytes the store holds (0 = DefaultBudget): the
	// newest copy of every object plus the kept changes. Past it the oldest
	// changes go first, across all objects, a deleted object as a whole once
	// its deletion is the oldest; the live objects' newest copies always
	// stay, so a source bigger than the budget keeps no history at all.
	Budget int
}

func (l Limits) withDefaults() Limits {
	if l.Budget <= 0 {
		l.Budget = DefaultBudget
	}
	return l
}

// Store holds the versions of every object of one source, by key (UID).
type Store struct {
	limits  Limits
	objects map[string]*object
	// started: the first Record (zero = none yet); horizon: the earliest
	// moment the store knows every object at (≥ started; moves forward as
	// old versions go)
	started, horizon time.Time
	bytes            int
	// rev is new with every change of what's kept (see Rev)
	rev int64
}

// revs is shared by all stores, so a rev never stands for two states.
var revs atomic.Int64

// Rev identifies what the store holds: the same as long as nothing was
// recorded, deleted or dropped.
func (s *Store) Rev() int64 { return s.rev }

func (s *Store) touch() { s.rev = revs.Add(1) }

type object struct {
	cur  *unstructured.Unstructured
	hash string // cur's content hash ("" = unknown)
	// curSize: cur's estimated size, counted in the store's bytes (the
	// newest copies count against the budget too, but a live object's never goes)
	curSize int
	// born: when the object was first recorded; deleted: when it went away
	// (zero = live)
	born, deleted time.Time
	// at[i], cells[i]: version first+i (cells: the server's table cells
	// with it, nil if none). deltas[i] turns version first+i into first+i+1
	// (one delta less than versions); size[i] estimates deltas[i] + cells.
	first  int
	at     []time.Time
	cells  [][]any
	deltas [][]fieldpath.Change
	size   []int
}

func (o *object) last() int { return o.first + len(o.at) - 1 }

// New returns a store with the given limits (zero fields = defaults).
func New(l Limits) *Store {
	return &Store{limits: l.withDefaults(), objects: map[string]*object{}, rev: revs.Add(1)}
}

// Record adds obj (normalized, not changed afterwards: the store keeps it)
// as the newest version of key, unless it equals the newest one. It
// returns the newest version number; versions count up per key from 1.
func (s *Store) Record(key string, obj *unstructured.Unstructured, at time.Time) int {
	return s.RecordItem(key, obj, "", nil, at)
}

// RecordHashed is Record with obj's content hash (normalize.Hash), which
// skips the diff for an unchanged object (resyncs, relists); "" = unknown.
func (s *Store) RecordHashed(key string, obj *unstructured.Unstructured, hash string, at time.Time) int {
	return s.RecordItem(key, obj, hash, nil, at)
}

// RecordItem is RecordHashed with the server's table cells of this version
// (for the past table; nil = none). Cells alone changing is a new version,
// unless only the clock moved them (see SameCell).
func (s *Store) RecordItem(key string, obj *unstructured.Unstructured, hash string, cells []any, at time.Time) int {
	return s.RecordSized(key, obj, hash, 0, cells, at)
}

// RecordSized is RecordItem with obj's estimated size (its JSON length,
// see normalize.HashSize; 0 = estimate here), for the memory accounting.
func (s *Store) RecordSized(key string, obj *unstructured.Unstructured, hash string, size int, cells []any, at time.Time) int {
	if size <= 0 {
		size = sizeOf(obj.Object)
	}
	if s.started.IsZero() {
		s.started, s.horizon = at, at
	}
	o, ok := s.objects[key]
	if !ok || !o.deleted.IsZero() {
		// back after a delete (a key without UID): a new object, as in the view
		if ok {
			s.drop(o)
		}
		s.objects[key] = &object{cur: obj, hash: hash, curSize: size, born: at, first: 1, at: []time.Time{at}, cells: [][]any{cells}, size: []int{0}}
		s.bytes += size
		s.touch()
		s.trim()
		return 1
	}
	sameCells := SameCells(o.cells[len(o.cells)-1], cells)
	if hash != "" && hash == o.hash && sameCells {
		return o.last()
	}
	var d []fieldpath.Change
	if hash == "" || hash != o.hash {
		d = fieldpath.Diff(o.cur.Object, obj.Object)
	}
	o.hash = hash
	if len(d) == 0 && sameCells {
		return o.last()
	}
	n := sizeOf(d) + sizeOf(cells)
	s.bytes += size - o.curSize
	o.cur, o.curSize = obj, size
	o.at = append(o.at, at)
	o.cells = append(o.cells, cells)
	o.deltas = append(o.deltas, d)
	o.size = append(o.size, n)
	s.bytes += n
	s.touch()
	s.trim()
	return o.last()
}

// SameCells compares two versions' table cells with SameCell.
func SameCells(a, b []any) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if !SameCell(a[i], b[i]) {
			return false
		}
	}
	return true
}

// SameCell reports whether two table cells of an unchanged object say the
// same: equal, or both the time ("5m", a timestamp counted back from one, a
// pod's "3 (5m ago)"). The server renders those against its clock, so they
// differ on every event, also on one that is only noise (a heartbeat).
func SameCell(a, b any) bool {
	if a == b {
		return true
	}
	x, ok := a.(string)
	if !ok {
		return false
	}
	y, ok := b.(string)
	if !ok {
		return false
	}
	n, xAgo, ok := strings.Cut(x, " (")
	m, yAgo, ok2 := strings.Cut(y, " (")
	if ok && ok2 && strings.HasSuffix(xAgo, " ago)") && strings.HasSuffix(yAgo, " ago)") {
		return n == m
	}
	return isTime(x) && isTime(y)
}

func isTime(s string) bool {
	if _, ok := humantime.Seconds(s); ok {
		return true
	}
	_, err := time.Parse(time.RFC3339Nano, s)
	return err == nil
}

// sizeOf estimates the memory a change list or cell list holds.
func sizeOf(v any) int {
	if v == nil {
		return 0
	}
	b, err := json.Marshal(v)
	if err != nil {
		return 64
	}
	return len(b) + 64
}

// trim applies the budget (past it, down to 90% so it doesn't run on every
// event): the oldest versions go first, across all objects, and the
// horizon moves to the newest dropped one.
func (s *Store) trim() {
	if s.bytes <= s.limits.Budget {
		return
	}
	// a version's change goes with the version before it: dropping an
	// object's oldest version (at[0]) means its state is known from at[1]
	// on, so the drop order is by at[1]. From its deletion on, no moment has
	// a deleted object: then (gone, its key) all of it goes.
	type old struct {
		o    *object
		at   time.Time
		gone string
	}
	var olds []old
	for k, o := range s.objects {
		for i := 1; i < len(o.at); i++ {
			olds = append(olds, old{o: o, at: o.at[i]})
		}
		if !o.deleted.IsZero() {
			olds = append(olds, old{o, o.deleted, k})
		}
	}
	sort.Slice(olds, func(i, j int) bool {
		a, b := olds[i], olds[j]
		if !a.at.Equal(b.at) {
			return a.at.Before(b.at)
		}
		return a.gone == "" && b.gone != "" // an object's changes before the object
	})
	goal := s.limits.Budget / 10 * 9
	for _, x := range olds {
		if s.bytes <= goal {
			break
		}
		if x.gone != "" {
			s.drop(x.o)
			delete(s.objects, x.gone)
		} else {
			s.dropOldest(x.o)
		}
		if x.at.After(s.horizon) {
			s.horizon = x.at
		}
	}
}

// dropOldest forgets an object's oldest version: the next becomes its first.
// The change that led to the next one isn't needed anymore.
func (s *Store) dropOldest(o *object) {
	s.bytes -= o.size[1]
	o.at, o.cells, o.deltas = o.at[1:], o.cells[1:], o.deltas[1:]
	o.size = append([]int{0}, o.size[2:]...)
	o.first++
}

func (s *Store) drop(o *object) {
	s.bytes -= o.curSize
	for _, n := range o.size {
		s.bytes -= n
	}
}

// Delete marks key as gone at at. Its history stays (the view's tombstone row
// still diffs, the past table still shows it) as long as the budget allows.
func (s *Store) Delete(key string, at time.Time) {
	if o, ok := s.objects[key]; ok && o.deleted.IsZero() {
		o.deleted = at
		s.touch()
	}
}

// Forget drops key's history at once.
func (s *Store) Forget(key string) {
	if o, ok := s.objects[key]; ok {
		s.drop(o)
		delete(s.objects, key)
		s.touch()
	}
}

// Gone is a deleted object: its last version.
type Gone struct {
	Key string
	// Last's Object is the store's own, not to be changed.
	Last Version
}

// Gone returns the deleted objects still kept, in no particular order.
func (s *Store) Gone() []Gone {
	var out []Gone
	for k, o := range s.objects {
		if !o.deleted.IsZero() {
			n := len(o.at) - 1
			out = append(out, Gone{k, Version{N: o.last(), At: o.at[n], Object: o.cur, Cells: o.cells[n]}})
		}
	}
	return out
}

// Keys calls f for every live (not deleted) key.
func (s *Store) Keys(f func(key string)) {
	for k, o := range s.objects {
		if o.deleted.IsZero() {
			f(k)
		}
	}
}

// Range returns key's oldest and newest kept version (0, 0 if unknown).
func (s *Store) Range(key string) (first, last int) {
	o, ok := s.objects[key]
	if !ok {
		return 0, 0
	}
	return o.first, o.last()
}

// Version is one reconstructed version of an object.
type Version struct {
	N  int
	At time.Time
	// Object is a copy; the caller may change it.
	Object *unstructured.Unstructured
	// Cells are the server's table cells with this version (nil if none).
	Cells []any
	// Changes turn the previous version into this one (nil for the oldest kept).
	Changes []fieldpath.Change
}

// Get reconstructs version n of key, walking back from the newest.
func (s *Store) Get(key string, n int) (Version, bool) {
	o, ok := s.objects[key]
	if !ok || n < o.first || n > o.last() {
		return Version{}, false
	}
	obj := o.cur.DeepCopy()
	for i := o.last(); i > n; i-- {
		if err := fieldpath.Revert(obj.Object, o.deltas[i-o.first-1]); err != nil {
			// can't happen for changes from Diff; an unreadable version is
			// reported as missing rather than shown wrong
			return Version{}, false
		}
	}
	v := Version{N: n, At: o.at[n-o.first], Object: obj, Cells: o.cells[n-o.first]}
	if n > o.first {
		v.Changes = o.deltas[n-o.first-1]
	}
	return v, true
}

// Pair is version To of an object and the one before it, read together.
type Pair struct {
	First, Last int
	Cur         Version
	// Prev is nil when Cur is the oldest kept version.
	Prev *Version
}

// Pair reconstructs version to of key (≤ 0 = the newest; clamped to the
// kept ones) and the version before it.
func (s *Store) Pair(key string, to int) (Pair, bool) {
	o, ok := s.objects[key]
	if !ok {
		return Pair{}, false
	}
	if to <= 0 {
		to = o.last()
	}
	to = max(o.first, min(to, o.last()))
	cur, ok := s.Get(key, to)
	if !ok {
		return Pair{}, false
	}
	p := Pair{First: o.first, Last: o.last(), Cur: cur}
	if to > o.first {
		// one step back from cur instead of a second walk from the newest
		prev := Version{N: to - 1, At: o.at[to-1-o.first], Object: cur.Object.DeepCopy(), Cells: o.cells[to-1-o.first]}
		if fieldpath.Revert(prev.Object.Object, cur.Changes) != nil {
			return Pair{}, false
		}
		if to-1 > o.first {
			prev.Changes = o.deltas[to-o.first-2]
		}
		p.Prev = &prev
	}
	return p, true
}

// VersionAt returns key's version current at t: the newest recorded at or
// before t; 0 if the object didn't exist then (not born yet, deleted at or
// before t) or t is before what's kept of it.
func (s *Store) VersionAt(key string, t time.Time) int {
	o, ok := s.objects[key]
	if !ok || t.Before(o.at[0]) || (!o.deleted.IsZero() && !t.Before(o.deleted)) {
		return 0
	}
	i := sort.Search(len(o.at), func(i int) bool { return o.at[i].After(t) })
	return o.first + i - 1
}

// At is every object as it was at t (those that existed then, see
// VersionAt), by key. t before the horizon is answered for the horizon.
func (s *Store) At(t time.Time) map[string]Version {
	t = later(t, s.horizon)
	out := map[string]Version{}
	for k := range s.objects {
		if n := s.VersionAt(k, t); n > 0 {
			if v, ok := s.Get(k, n); ok {
				out[k] = v
			}
		}
	}
	return out
}

func later(a, b time.Time) time.Time {
	if a.Before(b) {
		return b
	}
	return a
}

// Span is what the store can show: Horizon (complete from there on) to
// Newest (the last change); zero if nothing is recorded yet.
type Span struct {
	Horizon, Newest time.Time
}

// Span returns the store's time span.
func (s *Store) Span() Span {
	sp := Span{Horizon: s.horizon, Newest: s.horizon}
	for _, o := range s.objects {
		sp.Newest = later(sp.Newest, o.at[len(o.at)-1])
		sp.Newest = later(sp.Newest, o.deleted)
	}
	return sp
}

// Changes returns the moments in [from, to] something changed (a version
// after the horizon, an object added or deleted), ascending and
// deduplicated; keep (nil = all) limits them to some keys (a pane's rows).
// The state when recording started is no change.
func (s *Store) Changes(from, to time.Time, keep func(key string) bool) []time.Time {
	seen := map[time.Time]bool{}
	var out []time.Time
	add := func(t time.Time) {
		if t.After(s.horizon) && t.After(s.started) && !t.Before(from) && !t.After(to) && !seen[t] {
			seen[t] = true
			out = append(out, t)
		}
	}
	for k, o := range s.objects {
		if keep != nil && !keep(k) {
			continue
		}
		for _, t := range o.at {
			add(t)
		}
		if !o.deleted.IsZero() {
			add(o.deleted)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Before(out[j]) })
	return out
}

// Event is what happened to one object at a moment.
type Event struct {
	Key string
	// Deleted: it went away then; Cur is its last version.
	Deleted bool
	Cur     Version
	// Prev is the version before Cur; nil: the object was added.
	Prev *Version
}

// ChangedAt returns what happened at exactly t (one of Changes), in no
// particular order.
func (s *Store) ChangedAt(t time.Time) []Event {
	if !t.After(s.horizon) || !t.After(s.started) {
		return nil
	}
	var out []Event
	for k, o := range s.objects {
		if o.deleted.Equal(t) {
			if v, ok := s.Get(k, o.last()); ok {
				out = append(out, Event{Key: k, Deleted: true, Cur: v})
			}
			continue
		}
		i := sort.Search(len(o.at), func(i int) bool { return o.at[i].After(t) }) - 1
		if i < 0 || !o.at[i].Equal(t) {
			continue
		}
		if p, ok := s.Pair(k, o.first+i); ok {
			out = append(out, Event{Key: k, Cur: p.Cur, Prev: p.Prev})
		}
	}
	return out
}

// LogEvent is one change of one object, for a log of them.
type LogEvent struct {
	At      time.Time
	Key     string
	Added   bool
	Deleted bool
	// Object is the object's newest copy, for its name; not to be changed.
	Object *unstructured.Unstructured
	// Changes turn the version before into this one; Before and After are
	// the server's table cells with them.
	Changes       []fieldpath.Change
	Before, After []any
}

// Log returns the changes of the objects keep accepts (nil = all), the
// newest first, at most limit of the total returned with them.
func (s *Store) Log(keep func(key string) bool, limit int) ([]LogEvent, int) {
	// i: the version's index in the object; -1 = deleted
	type ref struct {
		at  time.Time
		key string
		o   *object
		i   int
	}
	var refs []ref
	for k, o := range s.objects {
		if keep != nil && !keep(k) {
			continue
		}
		for i, t := range o.at {
			// the oldest kept is a change only if the object was added then
			if t.After(s.horizon) && t.After(s.started) && (i > 0 || o.first == 1) {
				refs = append(refs, ref{t, k, o, i})
			}
		}
		if o.deleted.After(s.horizon) {
			refs = append(refs, ref{o.deleted, k, o, -1})
		}
	}
	sort.Slice(refs, func(i, j int) bool {
		if !refs[i].at.Equal(refs[j].at) {
			return refs[i].at.After(refs[j].at)
		}
		return refs[i].key < refs[j].key
	})
	out := make([]LogEvent, 0, min(limit, len(refs)))
	for _, r := range refs[:min(max(limit, 0), len(refs))] {
		e := LogEvent{At: r.at, Key: r.key, Object: r.o.cur, Added: r.i == 0, Deleted: r.i < 0}
		if r.i > 0 {
			e.Changes, e.Before, e.After = r.o.deltas[r.i-1], r.o.cells[r.i-1], r.o.cells[r.i]
		}
		out = append(out, e)
	}
	return out, len(refs)
}

// Counts returns how many updates of each object are kept (its versions but
// the oldest), deleted ones included.
func (s *Store) Counts() map[string]int {
	out := make(map[string]int, len(s.objects))
	for k, o := range s.objects {
		out[k] = o.last() - o.first
	}
	return out
}

// Updates returns when key's kept updates came, ascending.
func (s *Store) Updates(key string) []time.Time {
	o, ok := s.objects[key]
	if !ok {
		return nil
	}
	return append([]time.Time(nil), o.at[1:]...)
}

// FieldCount is how many of an object's updates changed a field.
type FieldCount struct {
	// Path is the field; "" = updates of the server's table cells alone.
	Path string
	N    int
}

// FieldCounts returns the fields key's kept updates changed, the most
// changed first.
func (s *Store) FieldCounts(key string) []FieldCount {
	o, ok := s.objects[key]
	if !ok {
		return nil
	}
	n := map[string]int{}
	for _, d := range o.deltas {
		if len(d) == 0 {
			n[""]++
		}
		for _, c := range d {
			n[c.Path.String()]++
		}
	}
	out := make([]FieldCount, 0, len(n))
	for p, c := range n {
		out = append(out, FieldCount{Path: p, N: c})
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].N != out[j].N {
			return out[i].N > out[j].N
		}
		return out[i].Path < out[j].Path
	})
	return out
}

// FieldChange is one value of a field over an object's history.
type FieldChange struct {
	At time.Time `json:"at"`
	// Value is the field's value from At on; Present false = absent.
	Value   any  `json:"value,omitempty"`
	Present bool `json:"present"`
	N       int  `json:"n"`
}

// Field returns how the field at p went over key's kept versions: its
// value at the oldest kept, then each version that changed it.
func (s *Store) Field(key string, p fieldpath.Path) []FieldChange {
	o, ok := s.objects[key]
	if !ok {
		return nil
	}
	first, ok := s.Get(key, o.first)
	if !ok {
		return nil
	}
	obj := first.Object.Object
	v, present := fieldpath.Lookup(obj, p)
	out := []FieldChange{{At: o.at[0], Value: v, Present: present, N: o.first}}
	for i, d := range o.deltas {
		// forward from the oldest kept: one change list per version
		if fieldpath.Apply(obj, d) != nil {
			return out // can't happen for changes from Diff
		}
		if !touches(d, p) {
			continue
		}
		nv, np := fieldpath.Lookup(obj, p)
		last := out[len(out)-1]
		if np == last.Present && fieldpath.Equal(nv, last.Value) {
			continue
		}
		out = append(out, FieldChange{At: o.at[i+1], Value: fieldpath.Copy(nv), Present: np, N: o.first + i + 1})
	}
	return out
}

// touches reports whether a change list may change the field at p: a
// change at p, inside it, or at one of its parents.
func touches(d []fieldpath.Change, p fieldpath.Path) bool {
	for _, c := range d {
		if fieldpath.Overlaps(c.Path, p) {
			return true
		}
	}
	return false
}

// Len returns the number of objects with history (for tests and status).
func (s *Store) Len() int { return len(s.objects) }

// Bytes returns the estimated memory the store holds: every object's
// newest copy plus the kept changes (JSON sizes; Go's maps take more).
func (s *Store) Bytes() int { return s.bytes }

// SetLimits changes the limits (zero fields = defaults) and applies them now
// (a lower budget drops old versions at once).
func (s *Store) SetLimits(l Limits) {
	s.limits = l.withDefaults()
	s.touch()
	s.trim()
}

// Limits returns the store's limits.
func (s *Store) Limits() Limits { return s.limits }
