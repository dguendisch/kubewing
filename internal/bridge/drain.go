package bridge

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/safety"
	"github.com/dguendisch/kubewing/internal/source"
)

// cordoned: a node's spec.unschedulable.
func cordoned(obj *unstructured.Unstructured) bool {
	if obj == nil {
		return false
	}
	u, _, _ := unstructured.NestedBool(obj.Object, "spec", "unschedulable")
	return u
}

// nodeAction says why a cordon, uncordon or drain doesn't apply to a row,
// "" if it does: a v1 node, cordoned for an uncordon and not for a cordon.
func nodeAction(kind string, r row) string {
	switch {
	case !r.isNode():
		return fmt.Sprintf("needs a node, not %s", strings.ToLower(r.kind()))
	case kind == safety.Cordon && cordoned(r.item.Object):
		return "node is already cordoned"
	case kind == safety.Uncordon && !cordoned(r.item.Object):
		return "node isn't cordoned"
	}
	return ""
}

// Cordon redeems a prepared cordon and marks the node unschedulable (kubectl cordon).
func (s *Service) Cordon(token string) error { return s.setUnschedulable(token, safety.Cordon) }

// Uncordon redeems a prepared uncordon and marks the node schedulable again (kubectl uncordon).
func (s *Service) Uncordon(token string) error { return s.setUnschedulable(token, safety.Uncordon) }

func (s *Service) setUnschedulable(token, kind string) error {
	a, target, err := s.guard.Redeem(token, kind)
	if err != nil {
		return err
	}
	r := target.(row)
	patch, err := unschedulablePatch(kind == safety.Cordon, a.UID)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if _, err := s.opts.Actor.Patch(ctx, r.cluster, r.res, "", a.Name, patch, false); err != nil {
		return fmt.Errorf("%s %s: %w", kind, a.Name, err)
	}
	s.refreshAfter(r)
	return nil
}

// unschedulablePatch sets spec.unschedulable, or removes it (false is its
// default, as kubectl uncordon leaves it), with the prepared UID.
func unschedulablePatch(on bool, uid string) ([]byte, error) {
	md := map[string]any{}
	if uid != "" {
		md["uid"] = uid
	}
	var v any
	if on {
		v = true
	}
	return json.Marshal(map[string]any{"metadata": md, "spec": map[string]any{"unschedulable": v}})
}

// DrainResult describes a started drain: its output and end come as a session's.
type DrainResult struct {
	Session string `json:"session"`
	Node    string `json:"node"`
	Context string `json:"context"`
}

// DrainStart redeems a prepared drain and runs it in the background, as a
// session without input: kubectl drain's lines are its output, its end
// the exit ("0", or why the drain failed). Closing the session stops the
// drain; the node stays cordoned, evicted pods stay gone.
func (s *Service) DrainStart(token string, o source.DrainOptions) (DrainResult, error) {
	return s.DrainStartIn(context.Background(), token, o)
}

// DrainStartIn is DrainStart for the calling window.
func (s *Service) DrainStartIn(ctx context.Context, token string, o source.DrainOptions) (DrainResult, error) {
	// a wrong option keeps the token: nothing was tried
	if o.GracePeriod != nil && *o.GracePeriod < 0 {
		return DrainResult{}, fmt.Errorf("grace period must be 0 or more seconds, not %d", *o.GracePeriod)
	}
	if o.Timeout < 0 {
		return DrainResult{}, fmt.Errorf("timeout must be 0 (none) or more seconds, not %d", o.Timeout)
	}
	a, target, err := s.guard.Redeem(token, safety.Drain)
	if err != nil {
		return DrainResult{}, err
	}
	r := target.(row)
	id := s.startSession(windowOf(ctx), 0, 0, func(ctx context.Context, st source.ExecStreams) error {
		defer s.refreshAfter(r)
		return s.opts.Actor.Drain(ctx, r.cluster, a.Name, o, st.Stdout)
	})
	return DrainResult{Session: id, Node: a.Name, Context: a.Context}, nil
}
