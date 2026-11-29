package bridge

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	yaml "go.yaml.in/yaml/v3"

	"github.com/dguendisch/kubewing/internal/expr"
	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/source"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// RelationshipIdentity is independent of a table row. The source pane fixes
// the cluster; UID, when known, prevents following a same-name replacement.
type RelationshipIdentity struct {
	Resource   string `json:"resource"`
	APIVersion string `json:"apiVersion"`
	Kind       string `json:"kind"`
	Namespace  string `json:"namespace,omitempty"`
	Name       string `json:"name"`
	UID        string `json:"uid,omitempty"`
}

type RelationshipReference struct {
	Object  RelationshipIdentity `json:"object"`
	Reasons []string             `json:"reasons"`
	// Line in the referring object's canonical YAML, for opening the field.
	Line int `json:"line,omitempty"`
}

// A group is either a set of direct references, a list query, or an explicit
// owned scan. Merely discovering groups never lists related objects.
type RelationshipGroup struct {
	ID         string                  `json:"id"`
	Label      string                  `json:"label"`
	Reason     string                  `json:"reason"`
	References []RelationshipReference `json:"references,omitempty"`
	Target     *relations.Target       `json:"target,omitempty"`
	Kind       string                  `json:"kind,omitempty"`
	APIVersion string                  `json:"apiVersion,omitempty"`
	Scan       *RelationshipIdentity   `json:"scan,omitempty"`
}

type RelationshipNode struct {
	Object    RelationshipIdentity `json:"object"`
	Groups    []RelationshipGroup  `json:"groups"`
	Status    string               `json:"status,omitempty"`
	Tone      string               `json:"tone,omitempty"`
	Error     string               `json:"error,omitempty"`
	Reasons   []string             `json:"reasons,omitempty"`
	Line      int                  `json:"line,omitempty"`
	Recorded  bool                 `json:"recorded,omitempty"`
	FetchedAt string               `json:"fetchedAt"`
}

type RelationshipPage struct {
	Items     []RelationshipNode  `json:"items"`
	Groups    []RelationshipGroup `json:"groups,omitempty"`
	Next      string              `json:"next,omitempty"`
	Note      string              `json:"note,omitempty"`
	FetchedAt string              `json:"fetchedAt"`
}

type relationshipRequest struct {
	cancel context.CancelFunc
	pane   string
}

func (s *Service) relationshipContext(paneID, request string) (context.Context, string, func(), error) {
	pn, err := s.pane(paneID)
	if err != nil {
		return nil, "", nil, err
	}
	pn.mu.Lock()
	cluster := pn.p.Source.Cluster
	pn.mu.Unlock()
	if request == "" {
		return nil, "", nil, errors.New("request id is required")
	}
	ctx, cancel := context.WithTimeout(context.Background(), scanWait)
	r := &relationshipRequest{cancel: cancel, pane: paneID}
	s.mu.Lock()
	if s.relationshipRequests == nil {
		s.relationshipRequests = map[string]*relationshipRequest{}
	}
	if old := s.relationshipRequests[request]; old != nil {
		old.cancel()
	}
	s.relationshipRequests[request] = r
	if s.panes[paneID] != pn {
		cancel()
	}
	s.mu.Unlock()
	return ctx, cluster, func() {
		cancel()
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.relationshipRequests[request] == r {
			delete(s.relationshipRequests, request)
		}
	}, nil
}

func (s *Service) CancelRelationship(request string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if r := s.relationshipRequests[request]; r != nil {
		r.cancel()
		delete(s.relationshipRequests, request)
	}
}

// RelationshipRoot uses the displayed version, including historical/deleted rows.
func (s *Service) RelationshipRoot(paneID, key string) (RelationshipNode, error) {
	pn, obj, err := s.rowObject(paneID, key)
	if err != nil {
		return RelationshipNode{}, err
	}
	pn.mu.Lock()
	cluster, res := pn.p.Source.Cluster, pn.res
	recorded := pn.view.Deleted(key) || !pn.view.At().IsZero()
	pn.mu.Unlock()
	obj = obj.DeepCopy()
	if obj.GetKind() == "" {
		obj.SetKind(res.Kind)
	}
	if obj.GetAPIVersion() == "" {
		obj.SetAPIVersion(res.GVR.GroupVersion().String())
	}
	n := s.relationshipNode(cluster, obj, "")
	n.Recorded = recorded
	return n, nil
}

type relationshipGetter interface {
	GetObject(context.Context, string, string, string, string) (*unstructured.Unstructured, error)
}

func (s *Service) relationshipGet(ctx context.Context, cluster string, ref RelationshipIdentity) RelationshipNode {
	n := RelationshipNode{Object: ref, Groups: []RelationshipGroup{}, FetchedAt: time.Now().UTC().Format(time.RFC3339)}
	getter, ok := s.opts.Actor.(relationshipGetter)
	if !ok {
		n.Status, n.Error = "Unverified", "object lookups are not available"
		return n
	}
	resource := ref.Resource
	if resource == "" {
		rel, err := s.relator()
		if err != nil {
			n.Status, n.Error = "Unverified", err.Error()
			return n
		}
		var namespaced bool
		resource, namespaced, err = rel.ResolveKind(cluster, ref.APIVersion, ref.Kind)
		if err != nil {
			n.Status, n.Error = "Unverified", err.Error()
			return n
		}
		if !namespaced {
			ref.Namespace = ""
		}
	}
	obj, err := getter.GetObject(ctx, cluster, resource, ref.Namespace, ref.Name)
	ref.Resource = resource
	n.Object = ref
	switch {
	case apierrors.IsNotFound(err):
		n.Status, n.Error, n.Tone = "Missing", err.Error(), "bad"
	case apierrors.IsForbidden(err):
		n.Status, n.Error, n.Tone = "Forbidden", err.Error(), "warn"
	case err != nil:
		n.Status, n.Error, n.Tone = "Unverified", err.Error(), "warn"
	case ref.UID != "" && ref.UID != string(obj.GetUID()):
		n.Status, n.Error, n.Tone = "Recreated", "another object now has this name", "warn"
	default:
		return s.relationshipNode(cluster, obj, resource)
	}
	return n
}

func (s *Service) RelationshipRefresh(paneID string, ref RelationshipIdentity, request string) (RelationshipNode, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return RelationshipNode{}, err
	}
	defer done()
	return s.relationshipGet(ctx, cluster, ref), nil
}

func (s *Service) relationshipNode(cluster string, obj *unstructured.Unstructured, resource string) RelationshipNode {
	obj = obj.DeepCopy()
	obj.SetManagedFields(nil) // provenance lines match the ordinary YAML viewer

	rel, _ := s.relator()
	if resource == "" && rel != nil {
		resource, _, _ = rel.ResolveKind(cluster, obj.GetAPIVersion(), obj.GetKind())
	}
	ref := RelationshipIdentity{resource, obj.GetAPIVersion(), obj.GetKind(), obj.GetNamespace(), obj.GetName(), string(obj.GetUID())}
	n := RelationshipNode{Object: ref, Groups: []RelationshipGroup{}, FetchedAt: time.Now().UTC().Format(time.RFC3339)}
	n.Status, _, _ = unstructured.NestedString(obj.Object, "status", "phase")
	health := s.Config().HealthRules()
	if health.Title(relations.GroupOf(ref.APIVersion), ref.Kind) != "" {
		if health.Healthy(obj.Object) {
			if n.Status == "" {
				n.Status = "Healthy"
			}
			n.Tone = "ok"
		} else {
			if n.Status == "" {
				n.Status = "Not healthy"
			}
			n.Tone = "warn"
		}
	}
	if obj.GetDeletionTimestamp() != nil {
		n.Status, n.Tone = "Terminating", "warn"
	}
	resolve := func(av, kind, ns, name, uid string) RelationshipIdentity {
		r := RelationshipIdentity{APIVersion: av, Kind: kind, Namespace: ns, Name: name, UID: uid}
		if rel != nil {
			var scoped bool
			var err error
			r.Resource, scoped, err = rel.ResolveKind(cluster, av, kind)
			if err == nil && !scoped {
				r.Namespace = ""
			}
		}
		return r
	}
	owners := RelationshipGroup{ID: "owners", Label: "Owned by", Reason: "metadata.ownerReferences"}
	for _, o := range relations.Owners(obj) {
		owners.References = append(owners.References, RelationshipReference{Object: resolve(o.APIVersion, o.Kind, ref.Namespace, o.Name, o.UID), Reasons: []string{"metadata.ownerReferences"}})
	}
	if len(owners.References) > 0 {
		n.Groups = append(n.Groups, owners)
	}
	for _, c := range relations.Children(obj) {
		id, label, reason := "owns", "Owns", "metadata.ownerReferences.uid = "+ref.UID
		if c.OwnerUID == "" {
			if ref.Kind == "Node" {
				id, label, reason = "runs", "Runs pods", c.FieldSelector
			} else if c.LabelSelector != "" {
				id, label, reason = "selects", "Selects pods", "spec.selector: "+c.LabelSelector
			} else {
				continue
			}
		}
		r := resolve(c.APIVersion, c.Kind, c.Namespace, "", "")
		if r.Resource == "" {
			r.Resource = c.Resource
		}
		n.Groups = append(n.Groups, RelationshipGroup{ID: id + ":" + c.Kind, Label: label, Reason: reason, Target: c.Target(r.Resource), Kind: c.Kind, APIVersion: c.APIVersion})
	}
	if root, err := relations.ObjectNode(obj.Object); err == nil {
		paths := relationshipPaths(root)
		refs := RelationshipGroup{ID: "references", Label: "References", Reason: "fields referring to other objects"}
		runs := RelationshipGroup{ID: "node", Label: "Runs on", Reason: "spec.nodeName"}
		seen := map[string]int{}
		for _, f := range s.Config().Rules().Match(root, relations.GroupOf(ref.APIVersion), ref.Kind, ref.Namespace) {
			if f.Rule == "owner" {
				continue
			}
			r := resolve(f.APIVersion, f.Kind, f.Namespace, f.Name, "")
			if f.Rule == "pv-claim" {
				r.UID, _, _ = unstructured.NestedString(obj.Object, "spec", "claimRef", "uid")
			}
			reason := paths[f.Line]
			if reason == "" {
				reason = fmt.Sprintf("%s (YAML line %d)", f.Rule, f.Line+1)
			}
			group := &refs
			if f.Rule == "node-name" && ref.Kind == "Pod" {
				group = &runs
			}
			key := group.ID + ":" + r.Resource + ":" + r.Kind + ":" + r.Namespace + ":" + r.Name
			if at, ok := seen[key]; ok {
				group.References[at].Reasons = append(group.References[at].Reasons, reason)
				continue
			}
			seen[key] = len(group.References)
			group.References = append(group.References, RelationshipReference{Object: r, Reasons: []string{reason}, Line: f.Line})
		}
		if len(runs.References) > 0 {
			n.Groups = append(n.Groups, runs)
		}
		if len(refs.References) > 0 {
			n.Groups = append(n.Groups, refs)
		}
	}
	if ref.UID != "" {
		scope := "in " + ref.Namespace
		if ref.Namespace == "" {
			scope = "all namespaces and cluster types"
		}
		n.Groups = append(n.Groups, RelationshipGroup{ID: "scan", Label: "Scan for owned…", Reason: scope, Scan: &ref})
	}
	return n
}

// RelationshipBranch reads at most 50 candidates per API page. A page can be
// empty after a UID/CEL filter and still have Next: the UI must offer Load more.
func (s *Service) RelationshipBranch(paneID string, group RelationshipGroup, cursor, request string) (RelationshipPage, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return RelationshipPage{}, err
	}
	defer done()
	page := RelationshipPage{Items: []RelationshipNode{}, FetchedAt: time.Now().UTC().Format(time.RFC3339)}
	if group.Scan != nil {
		rel, err := s.relator()
		if err != nil {
			return page, err
		}
		obj := &unstructured.Unstructured{Object: map[string]any{"metadata": map[string]any{"uid": group.Scan.UID, "namespace": group.Scan.Namespace}}}
		if group.Scan.UID == "" {
			return page, errors.New("no owner UID")
		}
		scan, err := s.scanOwned(ctx, rel, cluster, obj)
		if err != nil {
			return page, err
		}
		for _, r := range scan.Items {
			page.Groups = append(page.Groups, RelationshipGroup{ID: r.ID, Label: "Owns · " + r.Label, Reason: relations.OwnedFilter(group.Scan.UID), Target: r.Target, Kind: r.Kind})
		}
		page.Note = fmt.Sprintf("%d types scanned; %d skipped", scan.Scanned, scan.Skipped)
		if scan.SkipReason != "" {
			page.Note += ": " + scan.SkipReason
		}
		return page, ctx.Err()
	}
	if group.Target != nil {
		pager, ok := s.opts.Actor.(source.RelationPager)
		if !ok {
			return page, errors.New("paged relationship lists are unavailable")
		}
		t := group.Target
		items, next, err := pager.ListRelationPage(ctx, cluster, t.Resource, t.Namespace, t.LabelSelector, t.FieldSelector, cursor, 50)
		if err != nil {
			return page, err
		}
		page.Next = next
		var matches func(*unstructured.Unstructured) bool
		if t.Filter != "" {
			p, err := expr.Compile(t.Filter)
			if err != nil {
				return page, err
			}
			matches = func(o *unstructured.Unstructured) bool { ok, _ := p.Bool(o.Object); return ok }
		}
		for _, obj := range items {
			if matches != nil && !matches(obj) {
				continue
			}
			if obj.GetKind() == "" {
				obj.SetKind(group.Kind)
			}
			if obj.GetAPIVersion() == "" {
				obj.SetAPIVersion(group.APIVersion)
			}
			n := s.relationshipNode(cluster, obj, t.Resource)
			n.Reasons = []string{group.Reason}
			page.Items = append(page.Items, n)
		}
	} else {
		offset := 0
		if cursor != "" {
			offset, err = strconv.Atoi(cursor)
		}
		if err != nil || offset < 0 || offset > len(group.References) {
			return page, errors.New("invalid page cursor")
		}
		end := min(offset+50, len(group.References))
		if end < len(group.References) {
			page.Next = strconv.Itoa(end)
		}
		page.Items = make([]RelationshipNode, end-offset)
		var wg sync.WaitGroup
		sem := make(chan struct{}, scanParallel)
		for i, r := range group.References[offset:end] {
			wg.Add(1)
			go func() {
				defer wg.Done()
				select {
				case sem <- struct{}{}:
				case <-ctx.Done():
					return
				}
				defer func() { <-sem }()
				n := s.relationshipGet(ctx, cluster, r.Object)
				n.Reasons, n.Line = r.Reasons, r.Line
				page.Items[i] = n
			}()
		}
		wg.Wait()
	}
	sort.Slice(page.Items, func(i, j int) bool {
		a, b := page.Items[i].Object, page.Items[j].Object
		return strings.Join([]string{a.Kind, a.Name, a.Namespace}, "/") < strings.Join([]string{b.Kind, b.Name, b.Namespace}, "/")
	})
	return page, ctx.Err()
}

// Paths from the same canonical YAML used to match fields. Concrete indices
// keep custom globs useful as explanations, without changing rule semantics.
func relationshipPaths(root *yaml.Node) map[int]string {
	paths := map[int]string{}
	var walk func(*yaml.Node, string)
	walk = func(n *yaml.Node, path string) {
		switch n.Kind {
		case yaml.DocumentNode:
			for _, child := range n.Content {
				walk(child, path)
			}
		case yaml.MappingNode:
			for i := 0; i+1 < len(n.Content); i += 2 {
				key := n.Content[i].Value
				next := key
				if strings.ContainsAny(key, ".[]") {
					next = "[" + strconv.Quote(key) + "]"
				} else if path != "" {
					next = "." + key
				}
				walk(n.Content[i+1], path+next)
			}
		case yaml.SequenceNode:
			for i, child := range n.Content {
				walk(child, fmt.Sprintf("%s[%d]", path, i))
			}
		case yaml.ScalarNode:
			paths[n.Line-1] = path
		}
	}
	walk(root, "")
	return paths
}
