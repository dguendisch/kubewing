package bridge

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/dguendisch/kubewing/internal/relations"
	"github.com/dguendisch/kubewing/internal/source"
	rbacv1 "k8s.io/api/rbac/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
)

// RBACGrant keeps the evidence together: rules never lose the binding's
// namespace or the subject through which a service account receives them.
type RBACGrant struct {
	Binding    RelationshipIdentity `json:"binding"`
	Role       RelationshipIdentity `json:"role"`
	Subjects   []rbacv1.Subject     `json:"subjects"`
	Rules      []rbacv1.PolicyRule  `json:"rules"`
	Aggregated bool                 `json:"aggregated,omitempty"`
	Error      string               `json:"error,omitempty"`
}

// RBACReport is a bounded, on-demand snapshot of RBAC objects, not an
// authorization decision. Issues mean that even the RBAC evidence is partial.
type RBACReport struct {
	Root RelationshipIdentity `json:"root"`
	// ServiceAccount is the identity named by a pod, shared by all containers.
	// It is a name reference, not evidence of which credentials an app uses.
	ServiceAccount *RelationshipIdentity `json:"serviceAccount,omitempty"`
	Namespace      string                `json:"namespace,omitempty"`
	Rules          []rbacv1.PolicyRule   `json:"rules"`
	Aggregated     bool                  `json:"aggregated,omitempty"`
	Grants         []RBACGrant           `json:"grants"`
	Issues         []string              `json:"issues"`
	FetchedAt      string                `json:"fetchedAt"`
}

func rbacKind(apiVersion, kind string) bool {
	group := relations.GroupOf(apiVersion)
	return group == "" && (kind == "ServiceAccount" || kind == "Pod") || group == rbacv1.GroupName && (kind == "Role" || kind == "ClusterRole")
}

// RBAC reads current grants. Root identity is checked before any scan; a
// recorded or deleted object must never silently become its replacement.
// namespace limits RoleBindings, not ClusterRoleBindings. An empty value
// searches all namespaces (including bindings outside the account's own).
func (s *Service) RBAC(paneID string, ref RelationshipIdentity, namespace, request string) (RBACReport, error) {
	ctx, cluster, done, err := s.relationshipContext(paneID, request)
	if err != nil {
		return RBACReport{}, err
	}
	defer done()
	if !rbacKind(ref.APIVersion, ref.Kind) {
		return RBACReport{}, errors.New("RBAC views need a pod, service account, role or cluster role")
	}
	rel, err := s.relator()
	if err != nil {
		return RBACReport{}, err
	}
	getter, ok := s.opts.Actor.(relationshipGetter)
	if !ok {
		return RBACReport{}, errors.New("object lookups are unavailable")
	}
	// Resolve the kind ourselves rather than trusting a resource supplied by UI.
	ref.Resource, _, err = rel.ResolveKind(cluster, ref.APIVersion, ref.Kind)
	if err != nil {
		return RBACReport{}, err
	}
	if ref.Kind == "ClusterRole" {
		ref.Namespace = ""
	}
	root, err := getter.GetObject(ctx, cluster, ref.Resource, ref.Namespace, ref.Name)
	if err != nil {
		return RBACReport{}, err
	}
	if ref.UID != "" && ref.UID != string(root.GetUID()) {
		return RBACReport{}, errors.New("another object now has this name; reopen its RBAC view")
	}
	ref.UID = string(root.GetUID())
	namespace = strings.TrimSpace(namespace)
	if namespace == "*" {
		namespace = ""
	}
	if ref.Kind == "Role" {
		namespace = ref.Namespace
	}
	report := RBACReport{Root: ref, Namespace: namespace, Rules: []rbacv1.PolicyRule{}, Grants: []RBACGrant{}, Issues: []string{}, FetchedAt: time.Now().UTC().Format(time.RFC3339)}
	subject := ref
	if ref.Kind == "Pod" {
		name, _, err := unstructured.NestedString(root.Object, "spec", "serviceAccountName")
		if err != nil {
			return report, err
		}
		if name == "" {
			name = "default"
		}
		// RBAC binds this name. No service-account read or container scan is
		// needed to explain its grants, even with token automount disabled.
		subject = RelationshipIdentity{APIVersion: "v1", Kind: "ServiceAccount", Namespace: ref.Namespace, Name: name}
		report.ServiceAccount = &subject
	}
	permissions := subject.Kind == "ServiceAccount"
	if !permissions {
		report.Rules, report.Aggregated, err = rbacRules(root)
		if err != nil {
			return report, err
		}
	}
	pager, ok := s.opts.Actor.(source.RelationPager)
	if !ok {
		return report, errors.New("paged RBAC lists are unavailable")
	}
	type roleResult struct {
		ref        RelationshipIdentity
		rules      []rbacv1.PolicyRule
		aggregated bool
		err        error
	}
	roles := map[string]roleResult{}
	for _, kind := range []string{"RoleBinding", "ClusterRoleBinding"} {
		if ref.Kind == "Role" && kind == "ClusterRoleBinding" {
			continue // a cluster binding cannot reference a namespaced role
		}
		resource, _, err := rel.ResolveKind(cluster, rbacv1.SchemeGroupVersion.String(), kind)
		if err != nil {
			report.Issues = append(report.Issues, kind+": "+err.Error())
			continue
		}
		ns := namespace
		if kind == "ClusterRoleBinding" {
			ns = ""
		}
		bindings, listErr := rbacList(ctx, pager, cluster, resource, ns)
		if listErr != nil {
			report.Issues = append(report.Issues, kind+": "+listErr.Error())
		}
		for _, obj := range bindings {
			// Both binding kinds share these fields; conversion also rejects
			// malformed rules instead of silently treating them as no grants.
			var binding rbacv1.RoleBinding
			if err := runtime.DefaultUnstructuredConverter.FromUnstructured(obj.Object, &binding); err != nil {
				report.Issues = append(report.Issues, kind+" "+obj.GetName()+": "+err.Error())
				continue
			}
			subjects := rbacSubjects(binding.Subjects, obj.GetNamespace(), subject)
			if len(subjects) == 0 {
				continue
			}
			rr := binding.RoleRef
			if rr.APIGroup != rbacv1.GroupName || (rr.Kind != "Role" && rr.Kind != "ClusterRole") || (kind == "ClusterRoleBinding" && rr.Kind != "ClusterRole") {
				report.Issues = append(report.Issues, kind+" "+obj.GetName()+": invalid roleRef")
				continue
			}
			roleNS := ""
			if rr.Kind == "Role" {
				roleNS = obj.GetNamespace()
			}
			if !permissions && (rr.Kind != ref.Kind || rr.Name != ref.Name || roleNS != ref.Namespace) {
				continue
			}
			roleKey := rr.Kind + "/" + roleNS + "/" + rr.Name
			r, exists := roles[roleKey]
			if !exists {
				r.ref = RelationshipIdentity{APIVersion: rbacv1.SchemeGroupVersion.String(), Kind: rr.Kind, Namespace: roleNS, Name: rr.Name}
				if !permissions {
					r.ref, r.rules, r.aggregated = ref, report.Rules, report.Aggregated
				} else if len(roles) >= 500 {
					r.err = errors.New("role lookup limit reached (500); narrow the namespace")
				} else {
					r.ref.Resource, _, r.err = rel.ResolveKind(cluster, r.ref.APIVersion, rr.Kind)
					if r.err == nil {
						var role *unstructured.Unstructured
						role, r.err = getter.GetObject(ctx, cluster, r.ref.Resource, roleNS, rr.Name)
						if r.err == nil {
							r.ref.UID = string(role.GetUID())
							r.rules, r.aggregated, r.err = rbacRules(role)
						}
					}
				}
				roles[roleKey] = r
				if r.err != nil {
					report.Issues = append(report.Issues, roleKey+": "+r.err.Error())
				}
			}
			grant := RBACGrant{Binding: RelationshipIdentity{Resource: resource, APIVersion: rbacv1.SchemeGroupVersion.String(), Kind: kind, Namespace: obj.GetNamespace(), Name: obj.GetName(), UID: string(obj.GetUID())}, Role: r.ref, Subjects: subjects, Rules: r.rules, Aggregated: r.aggregated}
			if r.err != nil {
				grant.Error = r.err.Error()
			}
			if kind == "RoleBinding" {
				// Non-resource requests have no namespace and cannot use a RoleBinding.
				grant.Rules = []rbacv1.PolicyRule{}
				for _, rule := range r.rules {
					if len(rule.Resources) > 0 {
						rule.NonResourceURLs = nil
						grant.Rules = append(grant.Rules, rule)
					}
				}
			}
			report.Grants = append(report.Grants, grant)
		}
	}
	if errors.Is(ctx.Err(), context.Canceled) {
		return report, ctx.Err()
	}
	sort.Slice(report.Grants, func(i, j int) bool {
		a, b := report.Grants[i].Binding, report.Grants[j].Binding
		return a.Namespace+"/"+a.Kind+"/"+a.Name < b.Namespace+"/"+b.Kind+"/"+b.Name
	})
	return report, nil
}

func rbacRules(obj *unstructured.Unstructured) ([]rbacv1.PolicyRule, bool, error) {
	var role rbacv1.ClusterRole // Role shares rules; ClusterRole adds aggregationRule.
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(obj.Object, &role); err != nil {
		return nil, false, err
	}
	if role.Rules == nil {
		role.Rules = []rbacv1.PolicyRule{}
	}
	// The aggregation controller writes rules; don't synthesize a potentially
	// different set from its selector, or require permission to list all roles.
	return role.Rules, role.AggregationRule != nil, nil
}

func rbacSubjects(subjects []rbacv1.Subject, bindingNS string, root RelationshipIdentity) []rbacv1.Subject {
	var out []rbacv1.Subject
	seen := map[rbacv1.Subject]bool{}
	for _, subject := range subjects {
		if subject.Kind == "ServiceAccount" && subject.Namespace == "" {
			subject.Namespace = bindingNS
		}
		match := root.Kind != "ServiceAccount"
		if !match {
			switch subject.Kind {
			case "ServiceAccount":
				match = subject.APIGroup == "" && subject.Namespace == root.Namespace && subject.Name == root.Name
			case "User":
				match = (subject.APIGroup == "" || subject.APIGroup == rbacv1.GroupName) && subject.Name == "system:serviceaccount:"+root.Namespace+":"+root.Name
			case "Group":
				match = (subject.APIGroup == "" || subject.APIGroup == rbacv1.GroupName) && (subject.Name == "system:authenticated" || subject.Name == "system:serviceaccounts" || subject.Name == "system:serviceaccounts:"+root.Namespace)
			}
		}
		if match && !seen[subject] {
			out = append(out, subject)
			seen[subject] = true
		}
	}
	return out
}

func rbacList(ctx context.Context, pager source.RelationPager, cluster, resource, namespace string) ([]*unstructured.Unstructured, error) {
	var out []*unstructured.Unstructured
	cursor := ""
	seen := map[string]bool{}
	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		items, next, err := pager.ListRelationPage(ctx, cluster, resource, namespace, "", "", cursor, 500)
		if err != nil {
			return out, err
		}
		out = append(out, items...)
		if next == "" {
			return out, nil
		}
		if len(out) >= 10000 || seen[next] {
			return out, fmt.Errorf("listing stopped after %d bindings; narrow the namespace", len(out))
		}
		seen[next] = true
		cursor = next
	}
}
