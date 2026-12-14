package bridge

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	sigsyaml "sigs.k8s.io/yaml"

	"github.com/dguendisch/kubewing/internal/manifest"
	"github.com/dguendisch/kubewing/internal/safety"
)

// Apply ops: what an object's apply does.
const (
	ApplyCreate    = "create"
	ApplyConfigure = "configure"
	ApplyUnchanged = "unchanged"
	// ApplyUnknown: applied, but the object couldn't be read first (no get
	// permission), so whether it was created or changed is unknown.
	ApplyUnknown = "apply"
)

// ApplyOpened is an apply pane's cluster, checked: its context name.
type ApplyOpened struct {
	Context string `json:"context"`
}

// ApplyRequest is an apply pane's text, to apply to its cluster object by
// object, in order. Namespace is where namespaced objects naming none go.
// Force takes over fields other field managers own (kubectl apply
// --server-side --force-conflicts) instead of refusing them as conflicts.
type ApplyRequest struct {
	Cluster   string `json:"cluster"`
	Namespace string `json:"namespace"`
	YAML      string `json:"yaml"`
	Force     bool   `json:"force,omitempty"`
}

// ApplyObject is one object of an apply and what it does (or did).
type ApplyObject struct {
	// Line is where its document starts in the text (1-based).
	Line       int    `json:"line"`
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Name       string `json:"name"`
	Namespace  string `json:"namespace,omitempty"`
	// Op is ApplyCreate, ApplyConfigure or ApplyUnchanged; "" if it failed (Error).
	Op    string `json:"op,omitempty"`
	Error string `json:"error,omitempty"`
	// Conflict: Error lists fields other field managers own (force takes them over).
	Conflict bool `json:"conflict,omitempty"`
	// OtherNamespace: the object names a namespace other than the pane's.
	OtherNamespace bool `json:"otherNamespace,omitempty"`

	unresolved bool  // its kind isn't known to the cluster (yet)
	cause      error // why it failed
}

// ApplyPreview is what an apply would do, as the server's dry run reports
// it: each object's outcome, and the objects before and after, normalized
// as the object diff shows objects, a document each under a comment
// naming it (one that doesn't exist yet: the comment alone before; one
// that fails: the comment alone, with why, on both sides).
type ApplyPreview struct {
	Objects  []ApplyObject `json:"objects"`
	PrevNorm string        `json:"prevNorm"`
	CurNorm  string        `json:"curNorm"`
}

// applyTarget is what a prepared apply token writes: exactly the object
// the batch was prepared with.
type applyTarget struct {
	cluster   string
	obj       *unstructured.Unstructured
	namespace string
	force     bool
}

// ApplyOpen checks a cluster before its apply pane opens: as e before the
// editor opens, a read-only context refuses, before anyone types.
func (s *Service) ApplyOpen(cluster string) (ApplyOpened, error) {
	ctxName, err := s.applyContext(cluster)
	if err != nil {
		return ApplyOpened{}, err
	}
	return ApplyOpened{Context: ctxName}, nil
}

func (s *Service) applyContext(cluster string) (string, error) {
	if s.opts.Actor == nil {
		return "", fmt.Errorf("%s is not available", safety.Apply)
	}
	ctxName, err := s.contextName(cluster)
	if err != nil {
		return "", err
	}
	if rule := s.guard.RuleIn(ctxName, s.landscape(cluster)); rule.ReadOnly {
		return "", fmt.Errorf("%s: %w %q", safety.Apply, safety.ErrReadOnly, ctxName)
	}
	return ctxName, nil
}

// applyObjects reads an apply's text: at least one object.
func applyObjects(text string) ([]manifest.Object, error) {
	objs, err := manifest.Parse(text)
	if err != nil {
		return nil, err
	}
	if len(objs) == 0 {
		return nil, errors.New("nothing to apply: no object in the text")
	}
	return objs, nil
}

// ApplyCheck dry-runs every object of an apply on the server, writing
// nothing: validation, admission webhooks and field conflicts as the
// apply would meet them. An object failing doesn't stop the others; a
// text that doesn't parse (or names no object) is refused as a whole.
func (s *Service) ApplyCheck(req ApplyRequest) (ApplyPreview, error) {
	if _, err := s.applyContext(req.Cluster); err != nil {
		return ApplyPreview{}, err
	}
	objs, err := applyObjects(req.YAML)
	if err != nil {
		return ApplyPreview{}, err
	}
	s.mu.Lock()
	norm := s.norm
	s.mu.Unlock()
	var pv ApplyPreview
	var prev, cur strings.Builder
	for i, m := range objs {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		o, p, c := s.applyOne(ctx, req.Cluster, m.Object, req.Namespace, true, req.Force)
		cancel()
		o.Line = m.Line
		if o.Error != "" {
			// it stays as it is: no difference to show, the heading says why
			p, c = nil, nil
		}
		pv.Objects = append(pv.Objects, o)
		if i > 0 {
			prev.WriteString("---\n")
			cur.WriteString("---\n")
		}
		head := applyHeading(o)
		prev.WriteString(head)
		cur.WriteString(head)
		for _, side := range []struct {
			b   *strings.Builder
			obj *unstructured.Unstructured
		}{{&prev, p}, {&cur, c}} {
			if side.obj == nil {
				continue
			}
			y, err := sigsyaml.Marshal(norm.Normalize(side.obj).Object)
			if err != nil {
				return ApplyPreview{}, err
			}
			side.b.Write(y)
		}
	}
	pv.PrevNorm, pv.CurNorm = prev.String(), cur.String()
	return pv, nil
}

// applyHeading is the comment naming an object in the preview's documents
// (the same on both sides, so they line up), with what happens to it.
func applyHeading(o ApplyObject) string {
	what := o.Op
	switch {
	case o.Error != "":
		what = "fails"
	case o.Op == ApplyUnknown:
		what = "apply (it can't be read: created or configured is unknown)"
	}
	if o.OtherNamespace {
		what += ", in another namespace than the pane's"
	}
	head := fmt.Sprintf("# %s %s: %s\n", o.Kind, nsName(o.Namespace, o.Name), what)
	if o.Error != "" {
		head += "#   " + strings.ReplaceAll(strings.TrimSpace(o.Error), "\n", "\n#   ") + "\n"
	}
	return head
}

// applyOne applies one object, or dry-runs it: its kind resolved, put in
// the default namespace if it's namespaced and names none, read first (what
// it does, the preview's before) and sent. prev is nil for a create, cur
// nil if it failed.
func (s *Service) applyOne(ctx context.Context, cluster string, obj *unstructured.Unstructured, namespace string, dryRun, force bool) (o ApplyObject, prev, cur *unstructured.Unstructured) {
	o = ApplyObject{APIVersion: obj.GetAPIVersion(), Kind: obj.GetKind(), Name: obj.GetName(), Namespace: obj.GetNamespace()}
	res, _, err := s.rowType(cluster, obj)
	if err != nil {
		o.Error, o.cause, o.unresolved = err.Error(), err, true
		if o.Namespace == "" {
			o.Namespace = namespace
		}
		return o, nil, nil
	}
	// the text's version, not the group's preferred one: an apply patch must be sent to the version it's written in
	if gv, err := schema.ParseGroupVersion(o.APIVersion); err == nil {
		res.GVR.Version = gv.Version
	}
	u := obj.DeepCopy()
	switch {
	case !res.Namespaced:
		u.SetNamespace("")
	case u.GetNamespace() == "":
		u.SetNamespace(namespace)
	}
	o.Namespace = u.GetNamespace()
	o.OtherNamespace = res.Namespaced && obj.GetNamespace() != "" && obj.GetNamespace() != namespace
	// kubectl apply --server-side needs no get permission: without it the
	// apply still goes ahead, its outcome unknown.
	unreadable := false
	prev, err = s.opts.Actor.Get(ctx, cluster, res, o.Namespace, o.Name)
	switch {
	case apierrors.IsNotFound(err):
		prev = nil
	case apierrors.IsForbidden(err):
		prev, unreadable = nil, true
	case err != nil:
		o.Error, o.cause = err.Error(), err
		return o, nil, nil
	}
	body, err := json.Marshal(u.Object)
	if err != nil {
		o.Error, o.cause = err.Error(), err
		return o, prev, nil
	}
	cur, err = s.opts.Actor.Apply(ctx, cluster, res, o.Namespace, o.Name, body, dryRun, force)
	if err != nil {
		o.Error, o.cause, o.Conflict = err.Error(), err, apierrors.IsConflict(err) && !force
		return o, prev, nil
	}
	s.mu.Lock()
	norm := s.norm
	s.mu.Unlock()
	switch {
	case unreadable:
		o.Op = ApplyUnknown
	case prev == nil:
		o.Op = ApplyCreate
	case same(norm.Normalize(prev), norm.Normalize(cur)):
		o.Op = ApplyUnchanged
	default:
		o.Op = ApplyConfigure
	}
	return o, prev, cur
}

func same(a, b *unstructured.Unstructured) bool {
	x, err1 := json.Marshal(a.Object)
	y, err2 := json.Marshal(b.Object)
	return err1 == nil && err2 == nil && string(x) == string(y)
}

// PrepareApply checks an apply against the safety policy: a token per
// object (in the order of the text, as Rows), under one decision (one
// confirmation). Each object is dry-run again first: one that fails is left
// out (Skipped), unless it only fails because its namespace or its kind (a
// CRD) is created earlier in the same text; it's resolved when it's written,
// after the ones before it. Each token is bound to its object as read here,
// so the writes are what was confirmed.
func (s *Service) PrepareApply(req ApplyRequest) (MarkedBatch, error) {
	ctxName, err := s.applyContext(req.Cluster)
	if err != nil {
		return MarkedBatch{}, err
	}
	objs, err := applyObjects(req.YAML)
	if err != nil {
		return MarkedBatch{}, err
	}
	landscape := s.landscape(req.Cluster)
	var b MarkedBatch
	as := make([]safety.Action, 0, len(objs))
	targets := make([]any, 0, len(objs))
	var kept []*unstructured.Unstructured
	for i, m := range objs {
		u := m.Object
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		o, _, _ := s.applyOne(ctx, req.Cluster, u, req.Namespace, true, req.Force)
		cancel()
		if o.Error != "" && !createdBefore(kept, u, o) {
			b.Skipped = append(b.Skipped, fmt.Sprintf("%s %s: %s", u.GetKind(), nsName(o.Namespace, o.Name), firstLine(o.Error)))
			continue
		}
		resource, ns, rowNS := strings.ToLower(u.GetKind()), o.Namespace, o.Namespace
		if o.unresolved {
			// whether it's namespaced is known only once its CRD exists: the
			// row shows only a namespace the text names; the policy checks the
			// one it would go to if namespaced
			rowNS = u.GetNamespace()
		} else if res, typed, err := s.rowType(req.Cluster, u); err == nil {
			resource = resourceName(res, typed)
		}
		kept = append(kept, u)
		as = append(as, safety.Action{Kind: safety.Apply, Context: ctxName, Landscape: landscape, Resource: resource, Namespace: ns, Name: u.GetName()})
		targets = append(targets, applyTarget{cluster: req.Cluster, obj: u, namespace: req.Namespace, force: req.Force})
		kind := u.GetKind()
		if o.unresolved {
			kind += " (new kind)"
		}
		b.Rows = append(b.Rows, MarkedRow{Key: strconv.Itoa(i), Kind: kind, Name: u.GetName(), Namespace: rowNS})
	}
	if len(as) == 0 {
		return MarkedBatch{}, errors.New("nothing to apply: every object fails the dry run")
	}
	if b.Batch, err = s.guard.PrepareBatch(as, targets); err != nil {
		return MarkedBatch{}, err
	}
	if req.Force {
		b.Summary += ", forcing conflicts (taking over fields other managers own)"
	}
	return b, nil
}

// createdBefore: o (u's dry run) fails only because what it needs is
// created by an earlier object of the same text that is applied too: its
// CRD, or its namespace.
func createdBefore(earlier []*unstructured.Unstructured, u *unstructured.Unstructured, o ApplyObject) bool {
	gv, _ := schema.ParseGroupVersion(u.GetAPIVersion())
	var status apierrors.APIStatus
	nsMissing := apierrors.IsNotFound(o.cause) && errors.As(o.cause, &status) &&
		status.Status().Details != nil && status.Status().Details.Kind == "namespaces"
	for _, p := range earlier {
		egv, _ := schema.ParseGroupVersion(p.GetAPIVersion())
		switch {
		case o.unresolved && egv.Group == "apiextensions.k8s.io" && p.GetKind() == "CustomResourceDefinition":
			group, _, _ := unstructured.NestedString(p.Object, "spec", "group")
			kind, _, _ := unstructured.NestedString(p.Object, "spec", "names", "kind")
			if group == gv.Group && kind == u.GetKind() {
				return true
			}
		case nsMissing && egv.Group == "" && p.GetKind() == "Namespace" && p.GetName() == o.Namespace:
			return true
		}
	}
	return false
}

func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	return s
}

// Apply redeems a prepared apply and writes its object (a server-side
// apply); called for each token of the batch in turn. The open watches
// show it.
func (s *Service) Apply(token string) (ApplyObject, error) {
	_, target, err := s.guard.Redeem(token, safety.Apply)
	if err != nil {
		return ApplyObject{}, err
	}
	t := target.(applyTarget)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	o, _, _ := s.applyOne(ctx, t.cluster, t.obj, t.namespace, false, t.force)
	if o.Error != "" {
		return o, errors.New(o.Error)
	}
	return o, nil
}
