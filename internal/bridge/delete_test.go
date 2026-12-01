package bridge

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8stypes "k8s.io/apimachinery/pkg/types"

	"github.com/dguendisch/kubewing/internal/config"
	"github.com/dguendisch/kubewing/internal/safety"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
	"github.com/dguendisch/kubewing/internal/view"
)

func deleteSetup(t *testing.T, rules []config.ContextRule) (*Service, *eventLog, OpenResult) {
	t.Helper()
	tp, err := tape.Load("../../testdata/tapes/e2e-static.yaml")
	if err != nil {
		t.Fatal(err)
	}
	op := &tape.Opener{Tapes: map[string]*tape.Tape{"e2e-static": tp}}
	cfg := config.Defaults("")
	cfg.Config.Contexts = rules
	log := &eventLog{events: map[string][]any{}}
	svc := New(source.NewRegistry(op), log, Options{Actor: op, Config: &cfg})
	res, err := svc.Open("source: {resource: e2e-static}")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.Close(res.Pane) })
	svc.SetViewport(res.Pane, 0, 10)
	return svc, log, res
}

// lastRow returns the latest frame row for key on pane.
func lastRow(log *eventLog, pane, key string) (view.RowData, bool) {
	var row view.RowData
	found := false
	for _, e := range log.get(FrameEvent) {
		f := e.(FramePayload)
		if f.Pane != pane {
			continue
		}
		for _, r := range f.Frame.Rows {
			if r.Key == key {
				row, found = r, true
			}
		}
	}
	return row, found
}

func waitRow(t *testing.T, log *eventLog, pane, key string, ok func(view.RowData) bool) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if r, found := lastRow(log, pane, key); found && ok(r) {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	r, _ := lastRow(log, pane, key)
	t.Fatalf("row %s never matched; last: %+v", key, r)
}

func TestDeleteNeedsPreparedToken(t *testing.T) {
	svc, log, res := deleteSetup(t, nil)
	if res.Context != "tape" {
		t.Errorf("OpenResult.Context = %q, want the resolved context", res.Context)
	}
	waitRow(t, log, res.Pane, "s-web-0", func(view.RowData) bool { return true })

	if err := svc.Delete("forged", DeleteOptions{}); err == nil {
		t.Fatal("delete without a prepared token must be refused")
	}
	p, err := svc.Prepare("delete", res.Pane, "s-web-0")
	if err != nil {
		t.Fatal(err)
	}
	if !p.NeedsConfirm || p.Action.Resource != "e2e-static" || p.Action.Name != "web-0" || p.Action.UID != "s-web-0" || p.Action.Context != "tape" || p.Action.Namespace != "shop" {
		t.Errorf("pending: %+v", p)
	}
	if err := svc.Delete(p.Token, DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
	waitRow(t, log, res.Pane, "s-web-0", func(r view.RowData) bool { return r.Mark == view.MarkDeleted })
	if err := svc.Delete(p.Token, DeleteOptions{}); err == nil {
		t.Error("token reuse must be refused")
	}
	if _, err := svc.Prepare("delete", res.Pane, "s-web-0"); err == nil || !strings.Contains(err.Error(), "gone") {
		t.Errorf("deleting a tombstone: %v", err)
	}
}

func TestReadOnlyContextRefusesDelete(t *testing.T) {
	svc, log, res := deleteSetup(t, []config.ContextRule{{Match: "tape", Label: "PROD", ReadOnly: true}})
	waitRow(t, log, res.Pane, "s-web-0", func(view.RowData) bool { return true })
	if r := svc.ContextRule(res.Context); !r.ReadOnly || r.Label != "PROD" || r.Context != "tape" {
		t.Errorf("rule for the pane's context: %+v", r)
	}
	if _, err := svc.Prepare("delete", res.Pane, "s-web-0"); err == nil || !strings.Contains(err.Error(), "read-only") {
		t.Errorf("prepare on read-only: %v", err)
	}
}

// deleteRecorder records what a delete sends (a tape.Opener otherwise);
// gone makes Delete find the object gone.
type deleteRecorder struct {
	*tape.Opener
	calls []string
	opts  []source.DeleteOptions
	gone  bool
}

func (d *deleteRecorder) Patch(ctx context.Context, cluster string, res source.Resolved, namespace, name string, patch []byte, dryRun bool) (*unstructured.Unstructured, error) {
	d.calls = append(d.calls, "patch "+string(patch))
	return d.Opener.Patch(ctx, cluster, res, namespace, name, patch, dryRun)
}

func (d *deleteRecorder) Delete(ctx context.Context, cluster string, res source.Resolved, namespace, name string, uid k8stypes.UID, o source.DeleteOptions) error {
	d.calls = append(d.calls, "delete "+name)
	d.opts = append(d.opts, o)
	if d.gone {
		return apierrors.NewNotFound(schema.GroupResource{Resource: "pods"}, name)
	}
	return d.Opener.Delete(ctx, cluster, res, namespace, name, uid, o)
}

func TestDeleteOptions(t *testing.T) {
	tp, err := tape.Load("../../testdata/tapes/e2e-static.yaml")
	if err != nil {
		t.Fatal(err)
	}
	op := &tape.Opener{Tapes: map[string]*tape.Tape{"e2e-static": tp}}
	rec := &deleteRecorder{Opener: op}
	log := &eventLog{events: map[string][]any{}}
	cfg := config.Defaults("")
	svc := New(source.NewRegistry(op), log, Options{Actor: rec, Config: &cfg})
	res, err := svc.Open("source: {resource: e2e-static}")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { svc.Close(res.Pane) })
	svc.SetViewport(res.Pane, 0, 10)
	waitRow(t, log, res.Pane, "s-web-0", func(view.RowData) bool { return true })

	p, _ := svc.Prepare(safety.Delete, res.Pane, "s-web-0")
	if err := svc.Delete(p.Token, DeleteOptions{DeleteOptions: source.DeleteOptions{Cascade: "sideways"}}); err == nil || !strings.Contains(err.Error(), "unknown cascade") || rec.calls != nil {
		t.Errorf("unknown cascade: %v %q", err, rec.calls)
	}
	// nothing was tried: the token still deletes, the finalizers patched out first
	o := DeleteOptions{DeleteOptions: source.DeleteOptions{Cascade: "foreground", Force: true}, RemoveFinalizers: true}
	if err := svc.Delete(p.Token, o); err != nil {
		t.Fatal(err)
	}
	if want := []string{`patch {"metadata":{"finalizers":null,"uid":"s-web-0"}}`, "delete web-0"}; !slices.Equal(rec.calls, want) || rec.opts[0] != o.DeleteOptions {
		t.Errorf("calls %q, options %+v", rec.calls, rec.opts)
	}
	waitRow(t, log, res.Pane, "s-web-0", func(r view.RowData) bool { return r.Mark == view.MarkDeleted })

	rec.calls = nil
	p, _ = svc.Prepare(safety.Delete, res.Pane, "s-web-2")
	if err := svc.Delete(p.Token, DeleteOptions{}); err != nil || !slices.Equal(rec.calls, []string{"delete web-2"}) {
		t.Errorf("plain delete: %v %q", err, rec.calls)
	}

	// gone once its finalizers were (it was deleting already): deleted all the same
	rec.gone = true
	p, _ = svc.Prepare(safety.Delete, res.Pane, "s-web-3")
	if err := svc.Delete(p.Token, DeleteOptions{RemoveFinalizers: true}); err != nil {
		t.Errorf("gone after the patch: %v", err)
	}
	p, _ = svc.Prepare(safety.Delete, res.Pane, "s-web-4")
	if err := svc.Delete(p.Token, DeleteOptions{}); !apierrors.IsNotFound(err) {
		t.Errorf("gone without a patch: %v", err)
	}
}
