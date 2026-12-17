package bridge

import (
	"reflect"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/view"
)

func TestRolloutTarget(t *testing.T) {
	svc, _ := relSetup(t)
	deploys := openSynced(t, svc, "source: {resource: rel-rollout-deployments}", 1)
	sets := openSynced(t, svc, "source: {resource: rel-rollout-statefulsets}", 1)
	daemons := openSynced(t, svc, "source: {resource: rel-rollout-daemonsets}", 1)
	pods := openSynced(t, svc, "source: {resource: rel-rollout-pods}", 4)
	rss := openSynced(t, svc, "source: {resource: rel-replicasets}", 5)
	crs := openSynced(t, svc, "source: {resource: rel-controllerrevisions}", 5)

	// named for the pane's header: the filter has only the UID
	front := relations.Target{Resource: "rel-replicasets", Namespace: "lab", Filter: relations.OwnedFilter("ro-front"), Revisions: true, RolloutOf: &relations.Named{Kind: "Deployment", Name: "front"}}
	ledger := relations.Target{Resource: "rel-controllerrevisions", Namespace: "lab", Filter: relations.OwnedFilter("ro-ledger"), Revisions: true, RolloutOf: &relations.Named{Kind: "StatefulSet", Name: "ledger"}}
	agent := relations.Target{Resource: "rel-controllerrevisions", Namespace: "lab", Filter: relations.OwnedFilter("ro-agent"), Revisions: true, RolloutOf: &relations.Named{Kind: "DaemonSet", Name: "agent"}}
	for _, c := range []struct {
		name, pane, key string
		want            relations.Target
	}{
		{"deployment", deploys.Pane, "ro-front", front},
		{"stateful set", sets.Pane, "ro-ledger", ledger},
		{"daemon set", daemons.Pane, "ro-agent", agent},
		// a pod: its replica set looked up for the deployment; stateful and daemon sets own theirs directly
		{"pod of a deployment", pods.Pane, "rop-front", front},
		{"pod of a stateful set", pods.Pane, "rop-ledger", ledger},
		{"pod of a daemon set", pods.Pane, "rop-agent", agent},
		// a revision: its workload's history
		{"replica set", rss.Pane, "rr-front-6e", front},
		{"controller revision", crs.Pane, "rcr-agent-1", agent},
	} {
		got, err := svc.RolloutTarget(c.pane, c.key)
		if err != nil || !reflect.DeepEqual(got, c.want) {
			t.Errorf("%s: %+v %+v %v", c.name, got, got.RolloutOf, err)
		}
		info, err := svc.RowInfo(c.pane, c.key)
		if err != nil || !info.History {
			t.Errorf("%s: RowInfo.History = %+v %v", c.name, info, err)
		}
	}

	// nothing runs it, or its replica set is gone
	if _, err := svc.RolloutTarget(pods.Pane, "rop-lone"); err == nil || !strings.Contains(err.Error(), "no rollout history") {
		t.Errorf("lone pod: %v", err)
	}
	if info, _ := svc.RowInfo(pods.Pane, "rop-lone"); info.History {
		t.Error("lone pod: RowInfo.History")
	}
	relPods := openSynced(t, svc, "source: {resource: rel-pods}", 6)
	if _, err := svc.RolloutTarget(relPods.Pane, "rp-orphan-0"); err == nil || !strings.Contains(err.Error(), "old-5c4b") {
		t.Errorf("orphan pod: %v", err)
	}
	if _, err := svc.RolloutTarget(pods.Pane, "nope"); err == nil {
		t.Error("unknown row: want an error")
	}
}

func TestRolloutPane(t *testing.T) {
	svc, _ := relSetup(t)
	// the target as the frontend opens it: the newest revision first, its diff against the one before
	res := openSynced(t, svc, `{source: {resource: rel-replicasets, namespace: lab}, stages: [{filter: '`+relations.OwnedFilter("ro-front")+`'}, {revisions: true}]}`, 3)
	if res.Sort != "-REVISION" {
		t.Errorf("sort = %q", res.Sort)
	}
	for i, key := range []string{"rr-front-7f", "rr-front-6e", "rr-front-5d"} {
		if idx, _ := svc.RowIndex(res.Pane, key); idx != i {
			t.Errorf("%s at %d, want %d", key, idx, i)
		}
	}
	info, err := svc.RowInfo(res.Pane, "rr-front-7f")
	if err != nil || !info.Revisions || !info.HasPrev || info.Changes != 0 {
		t.Errorf("RowInfo = %+v %v", info, err)
	}
	if info, _ := svc.RowInfo(res.Pane, "rr-front-5d"); !info.Revisions || info.HasPrev {
		t.Errorf("oldest: RowInfo = %+v", info)
	}
	d, err := svc.Object(res.Pane, "rr-front-7f")
	if err != nil || d.Diff == nil || d.Diff.FromRevision != 2 || d.Diff.ToRevision != 4 {
		t.Errorf("detail = %+v %v", d.Diff, err)
	}

	// two marked revisions: marked as such, and diffed against each other
	if _, err := svc.Mark(res.Pane, view.MarkOp{Op: "toggle", Key: "rr-front-5d"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Mark(res.Pane, view.MarkOp{Op: "toggle", Key: "rr-front-7f"}); err != nil {
		t.Fatal(err)
	}
	marked, err := svc.Marked(res.Pane)
	if err != nil || len(marked) != 2 || !marked[0].Revision || !marked[1].Revision {
		t.Errorf("marked = %+v %v", marked, err)
	}
	if d, err := svc.ObjectPair(res.Pane, "rr-front-7f", "rr-front-5d"); err != nil || d.Diff.FromRevision != 1 || d.Diff.ToRevision != 4 {
		t.Errorf("pair = %+v %v", d.Diff, err)
	}

	// a plain replica set pane keeps kubectl's order and the row's own diff
	plain := openSynced(t, svc, "source: {resource: rel-replicasets, namespace: lab}", 3)
	if plain.Sort != "" {
		t.Errorf("plain sort = %q", plain.Sort)
	}
	if info, _ := svc.RowInfo(plain.Pane, "rr-front-7f"); info.Revisions || info.HasPrev {
		t.Errorf("plain RowInfo = %+v", info)
	}
}
