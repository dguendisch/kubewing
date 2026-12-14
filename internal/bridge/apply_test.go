package bridge

import (
	"context"
	"errors"
	"strconv"
	"strings"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
	"github.com/dguendisch/kubewing/internal/view"
)

// applySetup opens a pane on the apply tape (a kind of its own) and has
// the cluster-scoped volumes' tape too.
func applySetup(t *testing.T, rules []config.ContextRule) (*Service, *eventLog, OpenResult) {
	t.Helper()
	tapes := map[string]*tape.Tape{}
	for _, name := range []string{"e2e-apply", "rel-pvs"} {
		tp, err := tape.Load("../../testdata/tapes/" + name + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		tapes[name] = tp
	}
	op := &tape.Opener{Tapes: tapes}
	cfg := config.Defaults("")
	cfg.Config.Contexts = rules
	log := &eventLog{events: map[string][]any{}}
	svc := New(source.NewRegistry(op), log, Options{Actor: op, Config: &cfg})
	res, err := svc.Open("source: {resource: e2e-apply}")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.Close(res.Pane) })
	svc.SetViewport(res.Pane, 0, 10)
	return svc, log, res
}

const settings = `# the first is changed, the second new (in the pane's namespace), the third as it is
apiVersion: e2e.kubewing/v1
kind: Setting
metadata: {name: existing, namespace: settings}
spec: {value: two, size: 1}
---
apiVersion: e2e.kubewing/v1
kind: Setting
metadata: {name: fresh}
spec: {value: new}
---
apiVersion: e2e.kubewing/v1
kind: Setting
metadata:
  name: owned
  namespace: settings
  resourceVersion: "1" # copied from another cluster: not a precondition
spec: {value: theirs}
`

func TestApplyRoundTrip(t *testing.T) {
	svc, log, res := applySetup(t, nil)
	waitRow(t, log, res.Pane, "ap-existing", func(view.RowData) bool { return true })

	opened, err := svc.ApplyOpen("")
	if err != nil || opened.Context != "tape" {
		t.Fatalf("open: %+v, %v", opened, err)
	}
	req := ApplyRequest{Cluster: "", Namespace: "settings", YAML: settings}
	pv, err := svc.ApplyCheck(req)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, o := range pv.Objects {
		got = append(got, o.Op+" "+o.Namespace+"/"+o.Name+"@"+strconv.Itoa(o.Line)+o.Error)
	}
	if want := "configure settings/existing@2 create settings/fresh@7 unchanged settings/owned@12"; strings.Join(got, " ") != want {
		t.Errorf("objects = %q, want %q", got, want)
	}
	// both sides have every object's heading, so they line up; a new one is only on the right
	for _, want := range []string{"# Setting settings/existing: configure\n", "# Setting settings/fresh: create\n---\n", "value: one"} {
		if !strings.Contains(pv.PrevNorm, want) {
			t.Errorf("prev lacks %q:\n%s", want, pv.PrevNorm)
		}
	}
	for _, want := range []string{"value: two", "name: fresh", "namespace: settings", "# Setting settings/owned: unchanged\n"} {
		if !strings.Contains(pv.CurNorm, want) {
			t.Errorf("cur lacks %q:\n%s", want, pv.CurNorm)
		}
	}
	// the dry run wrote nothing
	if d, _ := svc.Object(res.Pane, "ap-existing"); !strings.Contains(d.YAML, "value: one") {
		t.Errorf("dry run persisted:\n%s", d.YAML)
	}

	b, err := svc.PrepareApply(req)
	if err != nil {
		t.Fatal(err)
	}
	if b.NeedsConfirm || len(b.Pending) != 3 || b.Summary != "apply 3 e2e-apply -n settings on tape" || b.Rows[1].Name != "fresh" || b.Rows[1].Namespace != "settings" {
		t.Errorf("batch: %+v", b)
	}
	var ops []string
	for _, p := range b.Pending {
		o, err := svc.Apply(p.Token)
		if err != nil {
			t.Fatal(err)
		}
		ops = append(ops, o.Op)
	}
	if strings.Join(ops, " ") != "configure create unchanged" {
		t.Errorf("applied: %v", ops)
	}
	// the watch shows what was written: the new object added, the changed one changed
	waitRow(t, log, res.Pane, "applied-1", func(r view.RowData) bool { return r.Cells[1] == "fresh" })
	waitRow(t, log, res.Pane, "ap-existing", func(view.RowData) bool {
		d, err := svc.Object(res.Pane, "ap-existing")
		return err == nil && strings.Contains(d.YAML, "value: two")
	})
	// tokens are single-use
	if _, err := svc.Apply(b.Pending[0].Token); err == nil {
		t.Error("a token applied twice")
	}
	// again: nothing changes
	pv, err = svc.ApplyCheck(req)
	if err != nil {
		t.Fatal(err)
	}
	for _, o := range pv.Objects {
		if o.Op != ApplyUnchanged {
			t.Errorf("applied again: %+v", o)
		}
	}
}

func TestApplyFailures(t *testing.T) {
	svc, _, _ := applySetup(t, []config.ContextRule{{Match: "*-dev", Confirm: []string{"apply"}}})
	pv, err := svc.ApplyCheck(ApplyRequest{Namespace: "settings", YAML: `apiVersion: e2e.kubewing/v1
kind: Setting
metadata: {name: owned, namespace: settings}
spec: {value: mine}
---
apiVersion: e2e.kubewing/v1
kind: Setting
metadata: {name: locked, namespace: settings}
spec: {value: open}
---
apiVersion: example.com/v1
kind: Gadget
metadata: {name: g}
---
apiVersion: v1
kind: PersistentVolume
metadata: {name: pv-new, namespace: settings}
`})
	if err != nil {
		t.Fatal(err)
	}
	o := pv.Objects
	if !o[0].Conflict || !strings.Contains(o[0].Error, `conflict with "kubectl-client-side-apply" using e2e.kubewing/v1: .spec.value`) {
		t.Errorf("conflict: %+v", o[0])
	}
	if o[1].Conflict || !strings.Contains(o[1].Error, "denied the request: locked by policy") {
		t.Errorf("webhook: %+v", o[1])
	}
	// an unknown kind (its CRD maybe first in the same text) fails alone
	if !strings.Contains(o[2].Error, `no matches for kind "Gadget"`) || o[2].Namespace != "settings" {
		t.Errorf("unknown kind: %+v", o[2])
	}
	// cluster-scoped: its namespace is dropped
	if o[3].Op != ApplyCreate || o[3].Namespace != "" || strings.Contains(pv.CurNorm, "namespace: settings\n  name: pv-new") {
		t.Errorf("cluster-scoped: %+v", o[3])
	}
	// a failing object stays as it is: its heading, with why, the same on both sides
	if !strings.Contains(pv.CurNorm, "# Setting settings/locked: fails\n#   admission webhook") || strings.Contains(pv.PrevNorm, "value: fixed") {
		t.Errorf("failure heading:\n%s\n---- before:\n%s", pv.CurNorm, pv.PrevNorm)
	}

	// force takes the field over
	forced, err := svc.ApplyCheck(ApplyRequest{Namespace: "settings", Force: true, YAML: "apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata: {name: owned, namespace: settings}\nspec: {value: mine}\n"})
	if err != nil || forced.Objects[0].Op != ApplyConfigure || forced.Objects[0].Error != "" {
		t.Errorf("forced: %+v, %v", forced, err)
	}

	for _, c := range []struct{ text, want string }{
		{"", "nothing to apply"},
		{"# just a comment\n", "nothing to apply"},
		{"apiVersion: v1\nkind: [\n", "yaml: line"},
		{"kind: Setting\nmetadata: {name: x}\n", "apiVersion and kind are needed"},
	} {
		if _, err := svc.ApplyCheck(ApplyRequest{YAML: c.text}); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: check %v, want %q", c.text, err, c.want)
		}
		if _, err := svc.PrepareApply(ApplyRequest{YAML: c.text}); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: prepare %v, want %q", c.text, err, c.want)
		}
	}

	// a context whose rule confirms applies asks, once for all of them
	b, err := svc.PrepareApply(ApplyRequest{Cluster: "tape-dev", Namespace: "settings", YAML: settings})
	if err != nil || !b.NeedsConfirm || b.Summary != "apply 3 e2e-apply -n settings on tape-dev" {
		t.Errorf("confirmed: %+v, %v", b, err)
	}
	// a token is for apply only
	d, err := svc.PrepareApply(ApplyRequest{Namespace: "settings", YAML: "apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata: {name: other}\n"})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := svc.guard.Redeem(d.Pending[0].Token, "delete"); err == nil || !strings.Contains(err.Error(), "issued for apply") {
		t.Errorf("redeemed as delete: %v", err)
	}
}

func TestApplyReadOnly(t *testing.T) {
	svc, _, _ := applySetup(t, []config.ContextRule{{Match: "*-prod", ReadOnly: true}})
	req := ApplyRequest{Cluster: "tape-prod", Namespace: "settings", YAML: settings}
	if _, err := svc.ApplyOpen("tape-prod"); err == nil || err.Error() != `apply: read-only context "tape-prod"` {
		t.Errorf("open: %v", err)
	}
	if _, err := svc.ApplyCheck(req); err == nil || !strings.Contains(err.Error(), "read-only context") {
		t.Errorf("check: %v", err)
	}
	if _, err := svc.PrepareApply(req); err == nil || !strings.Contains(err.Error(), "read-only context") {
		t.Errorf("prepare: %v", err)
	}
}

// versioned records the version each apply and read goes to.
type versioned struct {
	*tape.Opener
	versions []string
}

func (v *versioned) Get(ctx context.Context, cluster string, res source.Resolved, namespace, name string) (*unstructured.Unstructured, error) {
	v.versions = append(v.versions, "get "+res.GVR.Version)
	return v.Opener.Get(ctx, cluster, res, namespace, name)
}

func (v *versioned) Apply(ctx context.Context, cluster string, res source.Resolved, namespace, name string, obj []byte, dryRun, force bool) (*unstructured.Unstructured, error) {
	v.versions = append(v.versions, "apply "+res.GVR.Version)
	return v.Opener.Apply(ctx, cluster, res, namespace, name, obj, dryRun, force)
}

// An apply patch must go to the version its object is written in (the
// server refuses another), not the group's preferred one.
func TestApplyGoesToTheTextsVersion(t *testing.T) {
	tp, err := tape.Load("../../testdata/tapes/e2e-apply.yaml")
	if err != nil {
		t.Fatal(err)
	}
	op := &versioned{Opener: &tape.Opener{Tapes: map[string]*tape.Tape{"e2e-apply": tp}}}
	cfg := config.Defaults("")
	svc := New(source.NewRegistry(op.Opener), &eventLog{events: map[string][]any{}}, Options{Actor: op, Config: &cfg})
	if _, err := svc.ApplyCheck(ApplyRequest{Namespace: "settings", YAML: "apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata: {name: existing}\nspec: {value: one}\n"}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(op.versions, ", "); got != "get v1, apply v1" {
		t.Errorf("requests: %s", got)
	}
}

// Objects whose dry run fails are left out of the write, never applied blind.
func TestPrepareApplySkipsFailingObjects(t *testing.T) {
	svc, _, _ := applySetup(t, nil)
	text := `apiVersion: e2e.kubewing/v1
kind: Setting
metadata: {name: locked, namespace: settings}
spec: {value: open}
---
apiVersion: example.com/v1
kind: Gadget
metadata: {name: g}
---
apiVersion: v1
kind: PersistentVolume
metadata: {name: pv-new}
`
	b, err := svc.PrepareApply(ApplyRequest{Namespace: "settings", YAML: text})
	if err != nil {
		t.Fatal(err)
	}
	if len(b.Pending) != 1 || b.Rows[0].Name != "pv-new" || len(b.Skipped) != 2 ||
		!strings.Contains(b.Skipped[0], "Setting settings/locked: ") || !strings.Contains(b.Skipped[1], `no matches for kind "Gadget"`) {
		t.Errorf("batch: %+v", b)
	}
	if _, err := svc.PrepareApply(ApplyRequest{Namespace: "settings", YAML: strings.Split(text, "---")[0]}); err == nil || !strings.Contains(err.Error(), "every object fails") {
		t.Errorf("all failing: %v", err)
	}
	f, err := svc.PrepareApply(ApplyRequest{Namespace: "settings", Force: true, YAML: settings})
	if err != nil || !strings.Contains(f.Summary, "forcing conflicts") {
		t.Errorf("force must be in the confirmation: %+v, %v", f, err)
	}
}

func TestApplyCreatedBefore(t *testing.T) {
	obj := func(y string) *unstructured.Unstructured {
		u := &unstructured.Unstructured{}
		if err := u.UnmarshalJSON([]byte(y)); err != nil {
			t.Fatal(err)
		}
		return u
	}
	crd := obj(`{"apiVersion":"apiextensions.k8s.io/v1","kind":"CustomResourceDefinition","metadata":{"name":"gadgets.example.com"},"spec":{"group":"example.com","names":{"kind":"Gadget"}}}`)
	ns := obj(`{"apiVersion":"v1","kind":"Namespace","metadata":{"name":"new"}}`)
	gadget := obj(`{"apiVersion":"example.com/v1","kind":"Gadget","metadata":{"name":"g"}}`)
	cm := obj(`{"apiVersion":"v1","kind":"ConfigMap","metadata":{"name":"c","namespace":"new"}}`)
	nsGone := apierrors.NewNotFound(schema.GroupResource{Resource: "namespaces"}, "new")
	for _, tt := range []struct {
		name    string
		earlier []*unstructured.Unstructured
		u       *unstructured.Unstructured
		o       ApplyObject
		want    bool
	}{
		{"kind from an earlier CRD", []*unstructured.Unstructured{crd}, gadget, ApplyObject{unresolved: true}, true},
		{"kind without its CRD", []*unstructured.Unstructured{ns}, gadget, ApplyObject{unresolved: true}, false},
		{"namespace created earlier", []*unstructured.Unstructured{ns}, cm, ApplyObject{Namespace: "new", cause: nsGone}, true},
		{"namespace not in the text", []*unstructured.Unstructured{crd}, cm, ApplyObject{Namespace: "new", cause: nsGone}, false},
		{"another failure", []*unstructured.Unstructured{ns, crd}, cm, ApplyObject{Namespace: "new", cause: errors.New("webhook denied")}, false},
	} {
		if got := createdBefore(tt.earlier, tt.u, tt.o); got != tt.want {
			t.Errorf("%s: %v, want %v", tt.name, got, tt.want)
		}
	}
}

// forbiddenGet can apply but not read, as a typical deploy identity.
type forbiddenGet struct{ *tape.Opener }

func (forbiddenGet) Get(context.Context, string, source.Resolved, string, string) (*unstructured.Unstructured, error) {
	return nil, apierrors.NewForbidden(schema.GroupResource{Resource: "e2e-apply"}, "x", errors.New("no get"))
}

func TestApplyWithoutGetPermission(t *testing.T) {
	tp, err := tape.Load("../../testdata/tapes/e2e-apply.yaml")
	if err != nil {
		t.Fatal(err)
	}
	op := forbiddenGet{&tape.Opener{Tapes: map[string]*tape.Tape{"e2e-apply": tp}}}
	cfg := config.Defaults("")
	svc := New(source.NewRegistry(op.Opener), &eventLog{events: map[string][]any{}}, Options{Actor: op, Config: &cfg})
	pv, err := svc.ApplyCheck(ApplyRequest{Namespace: "dev", YAML: "apiVersion: e2e.kubewing/v1\nkind: Setting\nmetadata: {name: existing, namespace: settings}\nspec: {value: one}\n"})
	if err != nil {
		t.Fatal(err)
	}
	if o := pv.Objects[0]; o.Error != "" || o.Op != ApplyUnknown || !o.OtherNamespace || !strings.Contains(pv.CurNorm, "another namespace than the pane's") {
		t.Errorf("object: %+v\n%s", o, pv.CurNorm)
	}
}
