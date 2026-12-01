package bridge

import (
	"context"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/safety"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
	"github.com/dguendisch/kubewing/internal/view"
)

func drainSetup(t *testing.T, rules []config.ContextRule) (*Service, *eventLog, OpenResult, *tape.Opener) {
	t.Helper()
	op := &tape.Opener{Tapes: map[string]*tape.Tape{}}
	for _, name := range []string{"e2e-drain", "e2e-drain-pods"} {
		tp, err := tape.Load("../../testdata/tapes/" + name + ".yaml")
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[name] = tp
	}
	cfg := config.Defaults("")
	cfg.Config.Contexts = rules
	log := &eventLog{events: map[string][]any{}}
	svc := New(source.NewRegistry(op), log, Options{Actor: op, Config: &cfg})
	res, err := svc.Open("source: {resource: e2e-drain}")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.Close(res.Pane) })
	svc.SetViewport(res.Pane, 0, 10)
	waitRow(t, log, res.Pane, "dn-d", func(view.RowData) bool { return true })
	return svc, log, res, op
}

func TestCordonUncordon(t *testing.T) {
	svc, log, res, _ := drainSetup(t, nil)
	if info, err := svc.RowInfo(res.Pane, "dn-a"); err != nil || !info.Node || info.Cordoned {
		t.Fatalf("row info: %+v %v", info, err)
	}
	if _, err := svc.Prepare(safety.Uncordon, res.Pane, "dn-a"); err == nil || err.Error() != "uncordon: node isn't cordoned" {
		t.Errorf("uncordon of a schedulable node: %v", err)
	}
	if err := svc.Cordon("forged"); err == nil {
		t.Fatal("cordon without a prepared token must be refused")
	}
	p, err := svc.Prepare(safety.Cordon, res.Pane, "dn-a")
	if err != nil {
		t.Fatal(err)
	}
	if p.NeedsConfirm || p.Summary != "cordon e2e-drain/drain-a on tape" {
		t.Errorf("pending: %+v", p)
	}
	if err := svc.Uncordon(p.Token); err == nil || !strings.Contains(err.Error(), "issued for cordon") {
		t.Errorf("uncordon with a cordon token: %v", err)
	}
	p, _ = svc.Prepare(safety.Cordon, res.Pane, "dn-a")
	if err := svc.Cordon(p.Token); err != nil {
		t.Fatal(err)
	}
	waitRow(t, log, res.Pane, "dn-a", func(view.RowData) bool {
		info, err := svc.RowInfo(res.Pane, "dn-a")
		return err == nil && info.Cordoned
	})
	if _, err := svc.Prepare(safety.Cordon, res.Pane, "dn-a"); err == nil || err.Error() != "cordon: node is already cordoned" {
		t.Errorf("cordon of a cordoned node: %v", err)
	}
	p, err = svc.Prepare(safety.Uncordon, res.Pane, "dn-a")
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Uncordon(p.Token); err != nil {
		t.Fatal(err)
	}
	waitRow(t, log, res.Pane, "dn-a", func(view.RowData) bool {
		d, err := svc.Object(res.Pane, "dn-a")
		return err == nil && !strings.Contains(d.YAML, "unschedulable")
	})
}

func TestNodeActionsNeedANode(t *testing.T) {
	svc, log, res := deleteSetup(t, nil)
	waitRow(t, log, res.Pane, "s-web-1", func(view.RowData) bool { return true })
	if info, _ := svc.RowInfo(res.Pane, "s-web-1"); info.Node || info.Cordoned {
		t.Errorf("a pod isn't a node: %+v", info)
	}
	for _, k := range []string{safety.Cordon, safety.Uncordon, safety.Drain} {
		if _, err := svc.Prepare(k, res.Pane, "s-web-1"); err == nil || err.Error() != k+": needs a node, not pod" {
			t.Errorf("prepare %s on a pod: %v", k, err)
		}
	}
}

func TestReadOnlyContextRefusesNodeActions(t *testing.T) {
	svc, _, res, _ := drainSetup(t, []config.ContextRule{{Match: "tape", ReadOnly: true}})
	for _, k := range []string{safety.Cordon, safety.Drain} {
		if _, err := svc.Prepare(k, res.Pane, "dn-a"); err == nil || !strings.Contains(err.Error(), "read-only") {
			t.Errorf("%s on read-only: %v", k, err)
		}
	}
}

func TestDrainSession(t *testing.T) {
	svc, log, res, op := drainSetup(t, []config.ContextRule{{Match: "tape", Confirm: []string{"drain"}}})
	p, err := svc.Prepare(safety.Drain, res.Pane, "dn-b")
	if err != nil {
		t.Fatal(err)
	}
	if !p.NeedsConfirm {
		t.Error("confirm: [drain] must ask")
	}
	// a bad option keeps the token
	bad := int64(-2)
	if _, err := svc.DrainStart(p.Token, source.DrainOptions{GracePeriod: &bad}); err == nil {
		t.Error("a negative grace period must be refused")
	}
	r, err := svc.DrainStart(p.Token, source.DrainOptions{IgnoreDaemonSets: true, DeleteEmptyDirData: true})
	if err != nil {
		t.Fatal(err)
	}
	if r.Node != "drain-b" || r.Context != "tape" {
		t.Errorf("result: %+v", r)
	}
	out, exit := waitOutput(t, log, r.Session, func(_, exit string) bool { return exit != "" })
	if exit != "0" {
		t.Fatalf("exit %q, output:\n%s", exit, out)
	}
	for _, want := range []string{
		"node/drain-b cordoned\n",
		"Warning: deleting Pods with local storage: drain/cache-1; ignoring DaemonSet-managed Pods: drain/agent-b\n",
		"evicting pod drain/web-1\n", "pod/web-1 evicted\n", "pod/cache-1 evicted\n",
		"node/drain-b drained\n",
	} {
		if !strings.Contains(out, want) {
			t.Errorf("output lacks %q:\n%s", want, out)
		}
	}
	// the daemon set's pod stays
	if got := podsOn(t, op, "drain-b"); got != "agent-b" {
		t.Errorf("pods left on drain-b: %v", got)
	}
	if _, err := svc.DrainStart(p.Token, source.DrainOptions{}); err == nil {
		t.Error("token reuse must be refused")
	}
}

func TestDrainRefusedPodsFailIt(t *testing.T) {
	svc, log, res, op := drainSetup(t, nil)
	p, _ := svc.Prepare(safety.Drain, res.Pane, "dn-c")
	r, err := svc.DrainStart(p.Token, source.DrainOptions{IgnoreDaemonSets: true, DeleteEmptyDirData: true})
	if err != nil {
		t.Fatal(err)
	}
	_, exit := waitOutput(t, log, r.Session, func(_, exit string) bool { return exit != "" })
	if want := `unable to drain node "drain-c": cannot delete Pods that declare no controller (use --force to override): drain/bare`; exit != want {
		t.Errorf("exit %q, want %q", exit, want)
	}
	if got := podsOn(t, op, "drain-c"); got != "bare" {
		t.Errorf("nothing goes when a pod may not: %v", got)
	}
	// still cordoned, as kubectl leaves it
	waitRow(t, log, res.Pane, "dn-c", func(view.RowData) bool {
		info, err := svc.RowInfo(res.Pane, "dn-c")
		return err == nil && info.Cordoned
	})

	p, _ = svc.Prepare(safety.Drain, res.Pane, "dn-c")
	r, _ = svc.DrainStart(p.Token, source.DrainOptions{Force: true})
	out, exit := waitOutput(t, log, r.Session, func(_, exit string) bool { return exit != "" })
	if exit != "0" || !strings.Contains(out, "node/drain-c already cordoned\n") || !strings.Contains(out, "Warning: deleting Pods that declare no controller: drain/bare\n") {
		t.Errorf("forced drain: exit %q, output:\n%s", exit, out)
	}
}

func TestDrainStopsWhenClosed(t *testing.T) {
	svc, log, res, op := drainSetup(t, nil)
	p, _ := svc.Prepare(safety.Drain, res.Pane, "dn-b")
	r, err := svc.DrainStart(p.Token, source.DrainOptions{IgnoreDaemonSets: true, DeleteEmptyDirData: true})
	if err != nil {
		t.Fatal(err)
	}
	// web-1 takes a second to go: closed before
	waitOutput(t, log, r.Session, func(out, _ string) bool { return strings.Contains(out, "evicting pod drain/web-1") })
	if err := svc.SessionClose(r.Session); err != nil {
		t.Fatal(err)
	}
	_, exit := waitOutput(t, log, r.Session, func(_, exit string) bool { return exit != "" })
	if exit != "0" {
		t.Errorf("a stopped drain ends quietly: %q", exit)
	}
	if got := podsOn(t, op, "drain-b"); !strings.Contains(got, "web-1") {
		t.Errorf("web-1 must stay: %v", got)
	}
}

// podsOn names the pods of e2e-drain-pods still on a node.
func podsOn(t *testing.T, op *tape.Opener, node string) string {
	t.Helper()
	objs, err := op.ListObjects(context.Background(), "", "e2e-drain-pods", "", "spec.nodeName="+node)
	if err != nil {
		t.Fatal(err)
	}
	var out []string
	for _, o := range objs {
		out = append(out, o.GetName())
	}
	return strings.Join(out, ",")
}
