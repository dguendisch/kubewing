package view

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/fieldpath"
)

// Rollout history. A workload's revisions are objects of their own: a
// Deployment's ReplicaSets (the revision in an annotation), a StatefulSet's
// or DaemonSet's ControllerRevisions (a revision field, the pod template
// as a patch in data). A pane with the revisions stage diffs a revision's
// pod template against the one of the revision before it, of the same
// owner, among the pane's objects; [ / ] step through the owner's
// revisions by position (revision numbers have gaps: an undo renumbers).

// RevisionAnnotation is a ReplicaSet's revision, set by the deployment
// controller.
const RevisionAnnotation = "deployment.kubernetes.io/revision"

// revisionKind tells which kind of revision obj is: "rs", "cr" or "".
func (v *View) revisionKind(obj *unstructured.Unstructured) string {
	group, kind := v.opts.Group, v.opts.Kind
	if obj.GetKind() != "" {
		group, kind = "", obj.GetKind()
		if g, _, ok := strings.Cut(obj.GetAPIVersion(), "/"); ok {
			group = g
		}
	}
	switch {
	case group == "apps" && kind == "ReplicaSet":
		return "rs"
	case group == "apps" && kind == "ControllerRevision":
		return "cr"
	}
	return ""
}

// revisionNumber is a revision's number; ok false if obj isn't one.
func (v *View) revisionNumber(obj *unstructured.Unstructured) (int64, bool) {
	switch v.revisionKind(obj) {
	case "rs":
		n, err := strconv.ParseInt(obj.GetAnnotations()[RevisionAnnotation], 10, 64)
		return n, err == nil
	case "cr":
		return int64Of(obj.Object["revision"])
	}
	return 0, false
}

func int64Of(x any) (int64, bool) {
	switch n := x.(type) {
	case int64:
		return n, true
	case int:
		return int64(n), true
	case float64:
		return int64(n), n == float64(int64(n))
	}
	return 0, false
}

// revisionOwner is the UID of the workload a revision belongs to: its
// controller, else its first owner; "" for none (a bare replica set).
func revisionOwner(obj *unstructured.Unstructured) string {
	refs := obj.GetOwnerReferences()
	for _, r := range refs {
		if r.Controller != nil && *r.Controller {
			return string(r.UID)
		}
	}
	if len(refs) > 0 {
		return string(refs[0].UID)
	}
	return ""
}

// revisionTemplate is what a revision rolls out, as the workload's
// spec.template: a ReplicaSet's own, a ControllerRevision's from its
// patch (the $patch directive dropped).
func (v *View) revisionTemplate(obj *unstructured.Unstructured) *unstructured.Unstructured {
	var tpl map[string]any
	switch v.revisionKind(obj) {
	case "rs":
		tpl, _, _ = unstructured.NestedMap(obj.Object, "spec", "template")
	case "cr":
		tpl, _, _ = unstructured.NestedMap(obj.Object, "data", "spec", "template")
		delete(tpl, "$patch")
	}
	if tpl == nil {
		tpl = map[string]any{}
	}
	return &unstructured.Unstructured{Object: map[string]any{"spec": map[string]any{"template": tpl}}}
}

type revision struct {
	e *entry
	n int64
}

// revisionsOf lists the revisions of e's owner among the pane's objects
// (filtered out ones too: the one before is the one before, whatever the
// grep), oldest first; ok false if e isn't a revision. A revision without
// an owner is alone.
func (v *View) revisionsOf(e *entry) ([]revision, bool) {
	n, ok := v.revisionNumber(e.item.Object)
	if !ok {
		return nil, false
	}
	owner := revisionOwner(e.item.Object)
	if owner == "" {
		return []revision{{e, n}}, true
	}
	kind := v.revisionKind(e.item.Object)
	var out []revision
	for _, o := range v.entries {
		if !o.deletedAt.IsZero() || v.revisionKind(o.item.Object) != kind || revisionOwner(o.item.Object) != owner {
			continue
		}
		if m, ok := v.revisionNumber(o.item.Object); ok {
			out = append(out, revision{o, m})
		}
	}
	if !e.deletedAt.IsZero() {
		// a revision deleted meanwhile (past revisionHistoryLimit): still where it was
		out = append(out, revision{e, n})
	}
	slices.SortFunc(out, func(a, b revision) int {
		return cmp.Or(cmp.Compare(a.n, b.n), a.e.item.Object.GetCreationTimestamp().Compare(b.e.item.Object.GetCreationTimestamp().Time), cmp.Compare(a.e.key, b.e.key))
	})
	return out, true
}

// revisionVersions is versions for a pane with the revisions stage: the
// template of revision to (a position among the owner's revisions, 1 the
// oldest; ≤ 0 = e's own) against the one before it, and the revision's
// row (whose YAML the detail shows). ok false if e isn't a revision.
func (v *View) revisionVersions(e *entry, to int) (cur, prev *unstructured.Unstructured, info *DiffInfo, shown *entry, ok bool) {
	list, ok := v.revisionsOf(e)
	if !ok {
		return nil, nil, nil, nil, false
	}
	if to <= 0 || to > len(list) {
		to = slices.IndexFunc(list, func(r revision) bool { return r.e == e }) + 1
	}
	cur, prev, info, shown = v.revisionDiff(list, to-1, to)
	return cur, prev, info, shown, true
}

// revisionDiff diffs revision to against revision from (positions in
// list, 1 the oldest; from 0: none).
func (v *View) revisionDiff(list []revision, from, to int) (cur, prev *unstructured.Unstructured, info *DiffInfo, shown *entry) {
	at := func(r revision) string { return r.e.item.Object.GetCreationTimestamp().UTC().Format(time.RFC3339) }
	c := list[to-1]
	cur = v.revisionTemplate(c.e.item.Object)
	info = &DiffInfo{To: to, ToAt: at(c), First: 1, Last: len(list), Revisions: true, ToRevision: c.n}
	if from > 0 {
		p := list[from-1]
		prev = v.revisionTemplate(p.e.item.Object)
		info.From, info.FromAt, info.FromRevision = from, at(p), p.n
		for _, ch := range fieldpath.Diff(prev.Object, cur.Object) {
			info.Changes = append(info.Changes, ch.String())
		}
	}
	return cur, prev, info, c.e
}

// revisionPair is versions for two revisions of one workload, the older
// against the newer, in either order (two marked rows).
func (v *View) revisionPair(a, b string) (cur, prev *unstructured.Unstructured, info *DiffInfo, shown *entry, err error) {
	ea, ok := v.entries[a]
	if !ok {
		return nil, nil, nil, nil, fmt.Errorf("object %s not found", a)
	}
	eb, ok := v.entries[b]
	if !ok {
		return nil, nil, nil, nil, fmt.Errorf("object %s not found", b)
	}
	if !v.revisions {
		return nil, nil, nil, nil, errors.New("not a rollout history")
	}
	list, ok := v.revisionsOf(ea)
	pos := func(e *entry) int { return slices.IndexFunc(list, func(r revision) bool { return r.e == e }) + 1 }
	i, j := pos(ea), pos(eb)
	if !ok || j == 0 {
		return nil, nil, nil, nil, errors.New("not two revisions of the same workload")
	}
	if i > j {
		i, j = j, i
	}
	cur, prev, info, shown = v.revisionDiff(list, i, j)
	return cur, prev, info, shown, nil
}

// ObjectPair is the detail diff of two revisions of one workload in a
// rollout history: the older one's pod template against the newer one's,
// whichever key comes first. Key is a; the YAML is the newer one's.
func (v *View) ObjectPair(a, b string) (Detail, error) {
	cur, prev, info, shown, err := v.revisionPair(a, b)
	if err != nil {
		return Detail{}, err
	}
	return Detail{Key: a, Name: shown.item.Object.GetName(), Deleted: !shown.deletedAt.IsZero(), YAML: toYAML(v.full(shown)), CurNorm: toYAML(cur), PrevNorm: toYAML(prev), Diff: info}, nil
}

// revisionColumns are columns kubectl's table lacks for a kind of
// revision, shown by default after NAME: a ReplicaSet's revision, a
// ControllerRevision's images.
func (v *View) revisionColumns() []colSpec {
	switch {
	case v.opts.Group == "apps" && v.opts.Kind == "ReplicaSet":
		return []colSpec{{info: ColumnInfo{Name: "REVISION", Type: "number"}, numeric: true, cellIndex: -1, fromObject: func(obj *unstructured.Unstructured) string {
			return obj.GetAnnotations()[RevisionAnnotation]
		}}}
	case v.opts.Group == "apps" && v.opts.Kind == "ControllerRevision":
		return []colSpec{{info: ColumnInfo{Name: "IMAGES"}, cellIndex: -1, fromObject: revisionImages}}
	}
	return nil
}

// revisionImages lists a ControllerRevision's container images, as a
// ReplicaSet's IMAGES column does.
func revisionImages(obj *unstructured.Unstructured) string {
	list, _, _ := unstructured.NestedSlice(obj.Object, "data", "spec", "template", "spec", "containers")
	var images []string
	for _, c := range list {
		if m, ok := c.(map[string]any); ok {
			if s, ok := m["image"].(string); ok {
				images = append(images, s)
			}
		}
	}
	return strings.Join(images, ",")
}

// RevisionDiff reports whether a row's diff compares revisions (a pane
// with the revisions stage, the row a revision), and whether there's a
// revision before it.
func (v *View) RevisionDiff(key string) (revisions, hasPrev bool) {
	e, ok := v.entries[key]
	if !ok || !v.revisions {
		return false, false
	}
	list, ok := v.revisionsOf(e)
	if !ok {
		return false, false
	}
	return true, slices.IndexFunc(list, func(r revision) bool { return r.e == e }) > 0
}
