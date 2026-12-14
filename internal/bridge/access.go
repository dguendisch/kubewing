package bridge

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/source"
	authorizationv1 "k8s.io/api/authorization/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/util/validation"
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
	Check           AccessCheck    `json:"check"`
	Identity        AccessIdentity `json:"identity"`
	Allowed         bool           `json:"allowed"`
	Denied          bool           `json:"denied"`
	Reason          string         `json:"reason,omitempty"`
	EvaluationError string         `json:"evaluationError,omitempty"`
	CheckedAt       string         `json:"checkedAt"`
}

type AccessIdentity struct {
	Kind      string   `json:"kind"`
	Namespace string   `json:"namespace,omitempty"`
	Name      string   `json:"name,omitempty"`
	User      string   `json:"user,omitempty"`
	Groups    []string `json:"groups,omitempty"`
}

// Validate before selecting an endpoint: an incomplete/unknown identity must
// never silently become a review of the current connection.
func (i *AccessIdentity) subject() (*source.AccessSubject, error) {
	i.Namespace, i.Name, i.User = strings.TrimSpace(i.Namespace), strings.TrimSpace(i.Name), strings.TrimSpace(i.User)
	switch i.Kind {
	case "self":
		if i.Namespace != "" || i.Name != "" || i.User != "" || len(i.Groups) != 0 {
			return nil, errors.New("current connection identity cannot include another subject")
		}
		return nil, nil
	case "serviceAccount":
		if len(validation.IsDNS1123Label(i.Namespace)) != 0 || len(validation.IsDNS1123Subdomain(i.Name)) != 0 {
			return nil, errors.New("enter a valid service account namespace and name")
		}
		if i.User != "" || len(i.Groups) != 0 {
			return nil, errors.New("service account user and groups are derived from its namespace and name")
		}
		return &source.AccessSubject{User: "system:serviceaccount:" + i.Namespace + ":" + i.Name, Groups: []string{"system:authenticated", "system:serviceaccounts", "system:serviceaccounts:" + i.Namespace}}, nil
	case "user":
		if i.User == "" || i.Namespace != "" || i.Name != "" {
			return nil, errors.New("enter a username without service account fields")
		}
		groups := make([]string, 0, len(i.Groups))
		seen := map[string]bool{}
		for _, group := range i.Groups {
			group = strings.TrimSpace(group)
			if group == "" {
				return nil, errors.New("group names must not be empty")
			}
			if !seen[group] {
				groups = append(groups, group)
				seen[group] = true
			}
		}
		i.Groups = groups
		return &source.AccessSubject{User: i.User, Groups: groups}, nil
	default:
		return nil, errors.New("choose current connection, service account or user")
	}
}

// CheckAccess is diagnostic, including on locally read-only contexts. Neither
// listing RBAC objects nor reading the target is required. The pane fixes the
// connection; other subjects are evaluated by SubjectAccessReview with those
// same credentials, without impersonating the subject.
func (s *Service) CheckAccess(paneID string, check AccessCheck, identity AccessIdentity, request string) (AccessResult, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return AccessResult{}, err
	}
	defer done()
	subject, err := identity.subject()
	if err != nil {
		return AccessResult{}, err
	}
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
	// A cluster-scoped resource has no namespace: with one, the review would
	// count RoleBindings there, which never grant it. The form clears it only
	// for types it knows, so resolve it here too.
	if check.Namespace != "" {
		name := check.Resource
		if check.Group != "" {
			name += "." + check.Group
		}
		if res, err := s.reg.Opener().Resolve(cluster, name); err == nil && !res.Namespaced {
			check.Namespace = ""
		}
	}
	reviewer, ok := s.opts.Actor.(source.AccessReviewer)
	if !ok {
		return AccessResult{}, errors.New("access reviews are unavailable")
	}
	status, err := reviewer.ReviewAccess(ctx, cluster, authorizationv1.ResourceAttributes{Group: check.Group, Version: check.Version, Resource: check.Resource, Subresource: check.Subresource, Namespace: check.Namespace, Name: check.Name, Verb: check.Verb}, subject)
	if err != nil {
		if subject != nil && apierrors.IsForbidden(err) {
			return AccessResult{}, fmt.Errorf("the current connection cannot check other identities: permission to create subjectaccessreviews.authorization.k8s.io is required: %w", err)
		}
		return AccessResult{}, err
	}
	return AccessResult{Check: check, Identity: identity, Allowed: status.Allowed, Denied: status.Denied, Reason: status.Reason, EvaluationError: status.EvaluationError, CheckedAt: time.Now().UTC().Format(time.RFC3339)}, nil
}

// Completion is optional and scoped to one explicit namespace. It does not
// establish whether a service account exists or is usable for authentication.
func (s *Service) AccessServiceAccounts(paneID, namespace, request string) (source.AccessServiceAccounts, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return source.AccessServiceAccounts{}, err
	}
	defer done()
	namespace = strings.TrimSpace(namespace)
	if len(validation.IsDNS1123Label(namespace)) != 0 {
		return source.AccessServiceAccounts{}, errors.New("enter a service account namespace")
	}
	lister, ok := s.opts.Actor.(source.AccessIdentityLister)
	if !ok {
		return source.AccessServiceAccounts{}, errors.New("service account completion is unavailable")
	}
	return lister.ListAccessServiceAccounts(ctx, cluster, namespace)
}
