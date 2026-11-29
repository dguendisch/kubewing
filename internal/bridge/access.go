package bridge

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/source"
	authorizationv1 "k8s.io/api/authorization/v1"
)

type AccessTarget struct {
	Root       RelationshipNode `json:"root"`
	Namespaced bool             `json:"namespaced"`
}

// AccessTarget needs only the pane's resolved type and displayed metadata. An
// empty key opens a custom check even when listing the resource was forbidden.
func (s *Service) AccessTarget(paneID, key string) (AccessTarget, error) {
	pn, err := s.pane(paneID)
	if err != nil {
		return AccessTarget{}, err
	}
	pn.mu.Lock()
	res, ns, cluster, resource := pn.res, pn.p.Source.Namespace, pn.p.Source.Cluster, pn.p.Source.Resource
	pn.mu.Unlock()
	ref := RelationshipIdentity{Namespace: ns}
	recorded := false
	if key != "" {
		pn.mu.Lock()
		item, ok := pn.view.Item(key)
		recorded = pn.view.Deleted(key) || !pn.view.At().IsZero()
		pn.mu.Unlock()
		if !ok {
			return AccessTarget{}, fmt.Errorf("object %s not found", key)
		}
		obj := item.Object
		if pn.snapshot() {
			res, resource, err = s.rowType(cluster, obj)
			if err != nil {
				return AccessTarget{}, err
			}
		}
		ref.Name, ref.Namespace, ref.UID = obj.GetName(), obj.GetNamespace(), string(obj.GetUID())
		// All-resource panes carry the actual kind and version on each row.
		if obj.GetKind() != "" {
			ref.Kind = obj.GetKind()
		}
		if obj.GetAPIVersion() != "" {
			ref.APIVersion = obj.GetAPIVersion()
		}
	}
	if res.Kind == source.AllKind {
		resource = ""
	} else {
		if ref.Kind == "" {
			ref.Kind = res.Kind
		}
		if ref.APIVersion == "" {
			ref.APIVersion = res.GVR.GroupVersion().String()
		}
	}
	ref.Resource = resource // tapes intentionally have no GVR
	if res.GVR.Resource != "" {
		ref.Resource = res.GVR.GroupResource().String()
	}
	if !res.Namespaced {
		ref.Namespace = ""
	}
	return AccessTarget{Root: RelationshipNode{Object: ref, Groups: []RelationshipGroup{}, Recorded: recorded, FetchedAt: time.Now().UTC().Format(time.RFC3339)}, Namespaced: res.Namespaced}, nil
}

type AccessCheck struct {
	Group       string `json:"group"`
	Version     string `json:"version"`
	Resource    string `json:"resource"`
	Subresource string `json:"subresource"`
	Namespace   string `json:"namespace"`
	Name        string `json:"name"`
	Verb        string `json:"verb"`
}

type AccessResult struct {
	Check           AccessCheck `json:"check"`
	Allowed         bool        `json:"allowed"`
	Denied          bool        `json:"denied"`
	Reason          string      `json:"reason,omitempty"`
	EvaluationError string      `json:"evaluationError,omitempty"`
	CheckedAt       string      `json:"checkedAt"`
}

// CheckAccess is diagnostic, including on locally read-only contexts. Neither
// listing RBAC objects nor reading the target is required. The pane fixes the
// connection; callers cannot select a different user or impersonation here.
func (s *Service) CheckAccess(paneID string, check AccessCheck, request string) (AccessResult, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return AccessResult{}, err
	}
	defer done()
	for _, field := range []*string{&check.Group, &check.Version, &check.Resource, &check.Subresource, &check.Namespace, &check.Name, &check.Verb} {
		*field = strings.TrimSpace(*field)
	}
	if check.Resource == "" || check.Verb == "" {
		return AccessResult{}, errors.New("resource and verb are required")
	}
	if strings.ContainsAny(check.Resource, "/ \t\n") || strings.ContainsAny(check.Subresource, "/ \t\n") || strings.ContainsAny(check.Verb, "/ \t\n") {
		return AccessResult{}, errors.New("use separate resource, subresource and verb fields")
	}
	if check.Version == "" {
		check.Version = "*"
	}
	// These requests operate on collections. A name would check a different
	// authorization scope than the actual operation. Creating a subresource
	// (e.g. pods/exec) does carry its parent object's name.
	if check.Verb == "list" || check.Verb == "watch" || check.Verb == "deletecollection" || (check.Verb == "create" && check.Subresource == "") {
		check.Name = ""
	}
	reviewer, ok := s.opts.Actor.(source.AccessReviewer)
	if !ok {
		return AccessResult{}, errors.New("access reviews are unavailable")
	}
	status, err := reviewer.ReviewAccess(ctx, cluster, authorizationv1.ResourceAttributes{Group: check.Group, Version: check.Version, Resource: check.Resource, Subresource: check.Subresource, Namespace: check.Namespace, Name: check.Name, Verb: check.Verb})
	if err != nil {
		return AccessResult{}, err
	}
	return AccessResult{Check: check, Allowed: status.Allowed, Denied: status.Denied, Reason: status.Reason, EvaluationError: status.EvaluationError, CheckedAt: time.Now().UTC().Format(time.RFC3339)}, nil
}
