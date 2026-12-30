package tape

import (
	"context"
	"encoding/json"
	"fmt"
	"reflect"
	"strconv"
	"strings"
	"time"

	jsonpatch "gopkg.in/evanphx/json-patch.v4"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8stypes "k8s.io/apimachinery/pkg/types"

	"github.com/dguendisch/kubewing/internal/normalize"
	"github.com/dguendisch/kubewing/internal/source"
)

// ApplyConflictAnnotation makes Apply without force refuse an object as a
// field owned by another manager would: its value is "<manager> <field>",
// or several fields, separated by spaces.
const ApplyConflictAnnotation = "e2e.kubewing/apply-conflict"

// Apply implements source.Actor like a server-side apply on the tapes. An
// existing object of the kind (in any tape) gets the fields the applied
// one names, merged in (a fake of the field ownership an API server
// tracks: nothing is removed), and a new resourceVersion if that changed
// it; a new one is added to the tape serving its kind. Running replays of
// the tape see it modified or added. The fake webhook (RejectEditAnnotation)
// runs on the result; the fake conflict (ApplyConflictAnnotation), unless
// forced, on a change of the field it names.
func (o *Opener) Apply(_ context.Context, _ string, res source.Resolved, namespace, name string, obj []byte, dryRun, force bool) (*unstructured.Unstructured, error) {
	applied := &unstructured.Unstructured{}
	if err := json.Unmarshal(obj, &applied.Object); err != nil {
		return nil, err
	}
	av, kind := applied.GetAPIVersion(), applied.GetKind()
	if !res.Namespaced {
		namespace = ""
	}
	t, cur := o.applyTarget(av, kind, namespace, name)
	if t == nil {
		return nil, fmt.Errorf("no matches for kind %q in version %q", kind, av)
	}
	var u *unstructured.Unstructured
	if cur == nil {
		u = applied.DeepCopy()
		u.SetNamespace(namespace)
		u.SetResourceVersion("1")
		u.SetCreationTimestamp(metav1.NewTime(time.Now().UTC().Truncate(time.Second)))
	} else {
		before, err := json.Marshal(cur.Object)
		if err != nil {
			return nil, err
		}
		after, err := jsonpatch.MergePatch(before, obj)
		if err != nil {
			return nil, err
		}
		u = &unstructured.Unstructured{}
		if err := json.Unmarshal(after, &u.Object); err != nil {
			return nil, err
		}
		if c := cur.GetAnnotations()[ApplyConflictAnnotation]; c != "" && !force {
			manager, fields, _ := strings.Cut(c, " ")
			var causes []metav1.StatusCause
			list := ""
			for _, field := range strings.Fields(fields) {
				path := strings.Split(strings.TrimPrefix(field, "."), ".")
				was, _, _ := unstructured.NestedFieldNoCopy(cur.Object, path...)
				now, _, _ := unstructured.NestedFieldNoCopy(u.Object, path...)
				if !reflect.DeepEqual(was, now) {
					causes = append(causes, metav1.StatusCause{Type: metav1.CauseTypeFieldManagerConflict, Message: fmt.Sprintf("conflict with %q using %s", manager, av), Field: field})
					list += "\n- " + field
				}
			}
			// worded as the API server does: several on a line each
			switch len(causes) {
			case 0:
			case 1:
				return nil, apierrors.NewApplyConflict(causes, fmt.Sprintf("Apply failed with 1 conflict: conflict with %q using %s: %s", manager, av, causes[0].Field))
			default:
				return nil, apierrors.NewApplyConflict(causes, fmt.Sprintf("Apply failed with %d conflicts: conflicts with %q using %s:%s", len(causes), manager, av, list))
			}
		}
		u.SetNamespace(cur.GetNamespace())
		u.SetUID(cur.GetUID())
		u.SetResourceVersion(cur.GetResourceVersion())
		u.SetCreationTimestamp(cur.GetCreationTimestamp())
		if norm := normalize.New(); !reflect.DeepEqual(norm.Normalize(cur).Object, norm.Normalize(u).Object) {
			n, _ := strconv.Atoi(cur.GetResourceVersion())
			u.SetResourceVersion(strconv.Itoa(n + 1))
		}
	}
	if msg := u.GetAnnotations()[RejectEditAnnotation]; msg != "" {
		return nil, fmt.Errorf("admission webhook %q denied the request: %s", "reject.kubewing.test", msg)
	}
	if dryRun {
		if cur == nil {
			u.SetUID("dry-run")
		}
		source.StripManagedFields(u)
		return u, nil
	}
	o.mu.Lock()
	if cur == nil {
		o.applies++
		u.SetUID(k8stypes.UID(fmt.Sprintf("applied-%d", o.applies)))
		if o.created == nil {
			o.created = map[*Tape][]string{}
		}
		o.created[t] = append(o.created[t], string(u.GetUID()))
	}
	if o.edited == nil {
		o.edited = map[string]*unstructured.Unstructured{}
	}
	o.edited[string(u.GetUID())] = u.DeepCopy()
	ev := source.Event{Type: source.Modified, Item: source.Item{Object: u.DeepCopy(), Cells: t.cells(u)}}
	if cur == nil {
		ev.Type = source.Added
	}
	for _, ch := range o.live[t] {
		select {
		case ch <- ev:
		default: // a stuck replay misses it, like a dropped watch
		}
	}
	o.mu.Unlock()
	source.StripManagedFields(u)
	return u, nil
}

// applyTarget finds the object an apply is for, in any tape, and its
// tape; else the tape serving its kind (nil: none), where it's created.
func (o *Opener) applyTarget(apiVersion, kind, namespace, name string) (*Tape, *unstructured.Unstructured) {
	for _, t := range o.Tapes {
		if u := o.findIn(t, apiVersion, kind, namespace, name); u != nil {
			return t, u
		}
	}
	res, _, err := o.ResolveKind("", apiVersion, kind)
	if err != nil {
		return nil, nil
	}
	return o.Tapes[res], nil
}

// findIn is an object of a tape, as it is now (with edits and applies).
func (o *Opener) findIn(t *Tape, apiVersion, kind, namespace, name string) *unstructured.Unstructured {
	for _, u := range o.createdIn(t) {
		if u.GetAPIVersion() == apiVersion && u.GetKind() == kind && u.GetNamespace() == namespace && u.GetName() == name {
			return u
		}
	}
	found := t.find(namespace, name, "")
	if found == nil {
		return nil
	}
	u := found.Full()
	if u.GetAPIVersion() != apiVersion || u.GetKind() != kind {
		return nil
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.deleted[string(u.GetUID())] {
		return nil
	}
	if e, ok := o.edited[string(u.GetUID())]; ok {
		return e.DeepCopy()
	}
	if u.GetResourceVersion() == "" {
		u.SetResourceVersion("1")
	}
	return u
}

// cells are a row's table cells for an object the tape doesn't list:
// its own if it does, else its name in the first column.
func (t *Tape) cells(u *unstructured.Unstructured) []any {
	if f := t.find(u.GetNamespace(), u.GetName(), u.GetUID()); f != nil {
		return f.Cells
	}
	out := make([]any, len(t.Columns))
	for i := range out {
		out[i] = ""
	}
	if len(out) > 0 {
		out[0] = u.GetName()
	}
	return out
}
