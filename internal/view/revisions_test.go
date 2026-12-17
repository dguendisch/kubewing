package view

import (
	"slices"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/tape"
)

// revisionView replays a relation tape into a view of the kind the bridge
// would open it as, with the revisions stage or without.
func revisionView(t *testing.T, file, kind string, revisions bool) *View {
	t.Helper()
	tp, err := tape.Load("../../testdata/tapes/" + file)
	if err != nil {
		t.Fatal(err)
	}
	p := tp.Pipeline
	if revisions {
		p.Stages = append(p.Stages, pipeline.Stage{Revisions: true})
	}
	v, err := New(p, Options{Namespaced: true, Kind: kind, Group: "apps"})
	if err != nil {
		t.Fatal(err)
	}
	v.Apply(tp.InitialEvent(), t0)
	return v
}

func cellOf(t *testing.T, v *View, key, column string) string {
	t.Helper()
	col := slices.IndexFunc(v.cols, func(c colSpec) bool { return c.info.Name == column })
	if col < 0 {
		t.Fatalf("no column %s", column)
	}
	return v.Cells(key)[col]
}

func TestRevisionDiffOfReplicaSets(t *testing.T) {
	v := revisionView(t, "rel-replicasets.yaml", "ReplicaSet", true)
	// kubectl's table has no revision: Go reads it, after NAME
	names := []string{}
	for _, c := range v.cols {
		names = append(names, c.info.Name)
	}
	if !slices.Equal(names, []string{"NAMESPACE", "NAME", "REVISION", "READY"}) {
		t.Errorf("columns = %v", names)
	}
	if got := cellOf(t, v, "rr-front-7f", "REVISION"); got != "4" {
		t.Errorf("REVISION = %q", got)
	}

	// the newest (revision 4) against the one before (2): positions 3 and 2 of 3
	d, ok := v.Object("rr-front-7f")
	if !ok || d.Diff == nil {
		t.Fatalf("detail = %+v", d)
	}
	i := d.Diff
	if !i.Revisions || i.From != 2 || i.To != 3 || i.First != 1 || i.Last != 3 || i.FromRevision != 2 || i.ToRevision != 4 {
		t.Errorf("info = %+v", i)
	}
	if i.FromAt != "2026-01-02T09:00:00Z" || i.ToAt != "2026-01-03T09:00:00Z" {
		t.Errorf("times = %s → %s", i.FromAt, i.ToAt)
	}
	changes := strings.Join(i.Changes, "\n")
	for _, want := range []string{`spec.template.spec.containers[name=app].image: "front:2" → "front:3"`, "spec.template.spec.containers[name=app].env", "spec.template.metadata.labels.pod-template-hash"} {
		if !strings.Contains(changes, want) {
			t.Errorf("changes lack %q:\n%s", want, changes)
		}
	}
	// the sides are the templates, as the workload's spec.template; the YAML is the replica set's own
	if !strings.HasPrefix(d.CurNorm, "spec:\n  template:\n") || !strings.Contains(d.PrevNorm, "front:2") || !strings.Contains(d.YAML, "kind: ReplicaSet") || d.Name != "front-7f" {
		t.Errorf("detail = %+v", d)
	}

	// stepping to the oldest: another row's revision, nothing before it
	d, _ = v.ObjectAt("rr-front-7f", 1)
	if d.Name != "front-5d" || d.Key != "rr-front-7f" || d.PrevNorm != "" || d.Diff.From != 0 || d.Diff.To != 1 || d.Diff.ToRevision != 1 || !strings.Contains(d.YAML, "name: front-5d") {
		t.Errorf("oldest = %+v %+v", d, d.Diff)
	}
	// a row opens on its own revision
	if d, _ := v.Object("rr-front-6e"); d.Diff.To != 2 || d.Diff.ToRevision != 2 || d.Diff.FromRevision != 1 {
		t.Errorf("middle = %+v", d.Diff)
	}
	if v.HasPrev("rr-front-5d") || !v.HasPrev("rr-front-6e") {
		t.Error("HasPrev: the oldest has no revision before it, the others have")
	}
	// without a revision (no annotation): the row's own diff, as in any pane
	if d, _ := v.Object("rr-web-7d9f"); d.Diff != nil || d.PrevNorm != "" {
		t.Errorf("web = %+v", d.Diff)
	}
	if rev, _ := v.RevisionDiff("rr-web-7d9f"); rev {
		t.Error("RevisionDiff of a replica set without a revision")
	}
	if rev, prev := v.RevisionDiff("rr-front-6e"); !rev || !prev {
		t.Error("RevisionDiff")
	}

	// without the stage: the row's own previous version, as for any pane
	plain := revisionView(t, "rel-replicasets.yaml", "ReplicaSet", false)
	if d, _ := plain.Object("rr-front-7f"); d.Diff != nil || d.PrevNorm != "" {
		t.Errorf("plain = %+v", d)
	}
	if rev, _ := plain.RevisionDiff("rr-front-7f"); rev {
		t.Error("RevisionDiff without the stage")
	}
}

func TestRevisionDiffOfControllerRevisions(t *testing.T) {
	v := revisionView(t, "rel-controllerrevisions.yaml", "ControllerRevision", true)
	if got := cellOf(t, v, "rcr-agent-3", "IMAGES"); got != "agent:3" {
		t.Errorf("IMAGES = %q", got)
	}
	d, _ := v.Object("rcr-agent-3")
	i := d.Diff
	// the daemon set's three, not the stateful set's two
	if i.Last != 3 || i.To != 3 || i.FromRevision != 2 || i.ToRevision != 3 {
		t.Errorf("info = %+v", i)
	}
	changes := strings.Join(i.Changes, "\n")
	if !strings.Contains(changes, `spec.template.spec.containers[name=agent].image: "agent:2" → "agent:3"`) || !strings.Contains(changes, "spec.template.spec.tolerations") {
		t.Errorf("changes:\n%s", changes)
	}
	// the patch directive isn't part of the template
	if strings.Contains(d.CurNorm, "$patch") || strings.Contains(d.PrevNorm, "$patch") {
		t.Errorf("sides:\n%s\n%s", d.PrevNorm, d.CurNorm)
	}
	if d, _ := v.Object("rcr-ledger-2"); d.Diff.Last != 2 || d.Diff.FromRevision != 1 {
		t.Errorf("ledger = %+v", d.Diff)
	}
}

// Two marked revisions: the older against the newer, in either order.
func TestRevisionPair(t *testing.T) {
	v := revisionView(t, "rel-replicasets.yaml", "ReplicaSet", true)
	for _, keys := range [][2]string{{"rr-front-5d", "rr-front-7f"}, {"rr-front-7f", "rr-front-5d"}} {
		d, err := v.ObjectPair(keys[0], keys[1])
		if err != nil {
			t.Fatal(err)
		}
		i := d.Diff
		if d.Key != keys[0] || d.Name != "front-7f" || i.From != 1 || i.To != 3 || i.FromRevision != 1 || i.ToRevision != 4 || !strings.Contains(d.PrevNorm, "front:1") || !strings.Contains(d.CurNorm, "front:3") {
			t.Errorf("%v: %+v %+v", keys, d, i)
		}
		if !strings.Contains(strings.Join(i.Changes, "\n"), `"front:1" → "front:3"`) {
			t.Errorf("changes = %v", i.Changes)
		}
	}
	// another workload's (no revision here), or outside a rollout history: refused
	if _, err := v.ObjectPair("rr-front-5d", "rr-web-7d9f"); err == nil {
		t.Error("revisions of different workloads: want an error")
	}
	if _, err := revisionView(t, "rel-replicasets.yaml", "ReplicaSet", false).ObjectPair("rr-front-5d", "rr-front-7f"); err == nil {
		t.Error("without the revisions stage: want an error")
	}
}
