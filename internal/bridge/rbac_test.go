package bridge

import (
	"context"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/tape"
	rbacv1 "k8s.io/api/rbac/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
)

func rbacSetup(t *testing.T) (*Service, *tape.Opener, string, RelationshipIdentity) {
	t.Helper()
	s, op := relSetup(t)
	files, _ := filepath.Glob("../../testdata/tapes/rbac-*.yaml")
	for _, f := range files {
		tp, err := tape.Load(f)
		if err != nil {
			t.Fatal(err)
		}
		op.Tapes[strings.TrimSuffix(filepath.Base(f), ".yaml")] = tp
	}
	p := openSynced(t, s, "source: {resource: rel-serviceaccounts}", 1)
	n, err := s.RelationshipRoot(p.Pane, "rsa-gizmo")
	if err != nil {
		t.Fatal(err)
	}
	return s, op, p.Pane, n.Object
}

func addRBACBinding(t *testing.T, op *tape.Opener, name, ns, roleKind, role string, subjects ...rbacv1.Subject) {
	t.Helper()
	b := rbacv1.RoleBinding{TypeMeta: metav1.TypeMeta{APIVersion: rbacv1.SchemeGroupVersion.String(), Kind: "RoleBinding"}, ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: ns}, RoleRef: rbacv1.RoleRef{APIGroup: rbacv1.GroupName, Kind: roleKind, Name: role}, Subjects: subjects}
	obj, err := runtime.DefaultUnstructuredConverter.ToUnstructured(&b)
	if err != nil {
		t.Fatal(err)
	}
	op.Tapes["rel-rolebindings"].Initial = append(op.Tapes["rel-rolebindings"].Initial, tape.Object{Object: obj})
}

func TestRBACServiceAccountScopesAndSubjects(t *testing.T) {
	s, op, pane, ref := rbacSetup(t)
	addRBACBinding(t, op, "elsewhere", "tools", "ClusterRole", "audit-reader", rbacv1.Subject{Kind: "ServiceAccount", Namespace: "shop", Name: "gizmo"})
	addRBACBinding(t, op, "wrong-account", "tools", "ClusterRole", "audit-reader", rbacv1.Subject{Kind: "ServiceAccount", Name: "gizmo"})
	addRBACBinding(t, op, "username", "shop", "Role", "gizmo-reader", rbacv1.Subject{Kind: "User", APIGroup: rbacv1.GroupName, Name: "system:serviceaccount:shop:gizmo"})
	report, err := s.RBAC(pane, ref, "", t.Name())
	if err != nil || len(report.Issues) != 0 || len(report.Grants) != 4 {
		t.Fatalf("%+v: %v", report, err)
	}
	byName := map[string]RBACGrant{}
	for _, g := range report.Grants {
		byName[g.Binding.Name] = g
	}
	global := byName["audit-readers"]
	if len(global.Subjects) != 2 || len(global.Rules) != 3 || !global.Aggregated || global.Role.UID != "rbac-audit-reader" {
		t.Fatal(global)
	}
	local := byName["elsewhere"]
	if local.Binding.Namespace != "tools" || len(local.Rules) != 2 || local.Role.Namespace != "" || local.Rules[0].Resources[0] != "pods/log" || local.Rules[1].ResourceNames[0] != "public-config" {
		t.Fatal(local)
	}
	for _, rule := range local.Rules {
		if len(rule.NonResourceURLs) != 0 {
			t.Fatal("RoleBinding granted a non-resource URL")
		}
	}
	if byName["gizmo-reader"].Subjects[0].Namespace != "shop" {
		t.Fatal("omitted subject namespace must default to binding namespace")
	}
	limited, err := s.RBAC(pane, ref, "tools", t.Name())
	if err != nil || len(limited.Grants) != 2 || len(limited.Issues) != 0 {
		t.Fatalf("namespace restriction must retain cluster grants: %+v %v", limited, err)
	}
	info, _ := s.RowInfo(pane, "rsa-gizmo")
	jumps, _ := s.Relations(pane, "rsa-gizmo")
	if !info.RBAC || !jumps.RBAC {
		t.Fatal("RBAC entry points missing")
	}
}

func TestRBACGrantedToAndAggregatedRules(t *testing.T) {
	s, op, pane, _ := rbacSetup(t)
	ref := RelationshipIdentity{APIVersion: rbacv1.SchemeGroupVersion.String(), Kind: "Role", Name: "gizmo-reader", Namespace: "shop"}
	addRBACBinding(t, op, "same-role-name", "tools", "Role", "gizmo-reader", rbacv1.Subject{Kind: "User", Name: "bob"})
	report, err := s.RBAC(pane, ref, "tools", t.Name())
	if err != nil || len(report.Issues) != 0 || len(report.Grants) != 1 || len(report.Grants[0].Subjects) != 3 || report.Namespace != "shop" || len(report.Rules) != 1 {
		t.Fatalf("role must only find bindings in its own namespace: %+v %v", report, err)
	}
	if report.Grants[0].Subjects[1].Namespace != "tools" {
		t.Fatal("cross-namespace subject lost")
	}
	ref = RelationshipIdentity{APIVersion: rbacv1.SchemeGroupVersion.String(), Kind: "ClusterRole", Name: "audit-reader"}
	addRBACBinding(t, op, "local-audit", "shop", "ClusterRole", "audit-reader", rbacv1.Subject{Kind: "Group", Name: "devs"})
	report, err = s.RBAC(pane, ref, "", t.Name())
	if err != nil || len(report.Issues) != 0 || len(report.Grants) != 2 || !report.Aggregated || len(report.Rules) != 3 {
		t.Fatalf("%+v %v", report, err)
	}
	stored, _ := op.GetObject(context.Background(), "", "rbac-clusterroles", "", "audit-reader")
	want, _, _ := rbacRules(stored)
	if !reflect.DeepEqual(report.Rules, want) {
		t.Fatal("aggregation must use stored rules, without inventing selector matches")
	}
}

func TestRBACIncompleteListsAndRoles(t *testing.T) {
	s, op, pane, ref := rbacSetup(t)
	denied := apierrors.NewForbidden(schema.GroupResource{Resource: "rolebindings"}, "", errors.New("test denial"))
	s.opts.Actor = treeActor{Opener: op, get: op.GetObject, page: func(ctx context.Context, c, r, ns, ls, fs, cursor string, limit int) ([]*unstructured.Unstructured, string, error) {
		if r == "rel-rolebindings" {
			return nil, "", denied
		}
		return op.ListRelationPage(ctx, c, r, ns, ls, fs, cursor, limit)
	}}
	report, err := s.RBAC(pane, ref, "", t.Name())
	if err != nil || len(report.Grants) != 1 || len(report.Issues) != 1 || !strings.Contains(report.Issues[0], "forbidden") {
		t.Fatalf("must retain global grants with incomplete warning: %+v %v", report, err)
	}
	s.opts.Actor = treeActor{Opener: op, get: func(ctx context.Context, c, r, ns, name string) (*unstructured.Unstructured, error) {
		if r == "rel-roles" {
			return nil, apierrors.NewNotFound(schema.GroupResource{Resource: r}, name)
		}
		return op.GetObject(ctx, c, r, ns, name)
	}}
	report, err = s.RBAC(pane, ref, "", t.Name())
	if err != nil || len(report.Grants) != 2 || len(report.Issues) != 1 || report.Grants[1].Error == "" || report.Grants[1].Binding.Name != "gizmo-reader" {
		t.Fatalf("missing roles must keep the binding visible: %+v %v", report, err)
	}
}

func TestRBACIdentityAndPartialPages(t *testing.T) {
	s, op, pane, ref := rbacSetup(t)
	ref.UID = "previous-incarnation"
	if _, err := s.RBAC(pane, ref, "", t.Name()); err == nil || !strings.Contains(err.Error(), "another object") {
		t.Fatal(err)
	}
	ref.UID = "rsa-gizmo"
	pages := 0
	s.opts.Actor = treeActor{Opener: op, get: op.GetObject, page: func(ctx context.Context, c, r, ns, ls, fs, cursor string, limit int) ([]*unstructured.Unstructured, string, error) {
		if r != "rel-rolebindings" {
			return op.ListRelationPage(ctx, c, r, ns, ls, fs, cursor, limit)
		}
		pages++
		if cursor != "" {
			return nil, "", errors.New("later page unavailable")
		}
		items, _, err := op.ListRelationPage(ctx, c, r, ns, ls, fs, cursor, limit)
		return items, "next", err
	}}
	report, err := s.RBAC(pane, ref, "", t.Name())
	if err != nil || pages != 2 || len(report.Grants) != 2 || len(report.Issues) != 1 {
		t.Fatalf("earlier pages must survive a later failure: %+v %v", report, err)
	}
	ref.APIVersion = "custom.example/v1"
	if _, err := s.RBAC(pane, ref, "", t.Name()); err == nil {
		t.Fatal("accepted a custom kind called ServiceAccount")
	}
}

func TestRBACServiceAccountGroups(t *testing.T) {
	root := RelationshipIdentity{Kind: "ServiceAccount", Namespace: "shop", Name: "gizmo"}
	for _, tc := range []struct {
		name string
		want bool
	}{
		{"system:authenticated", true}, {"system:serviceaccounts", true}, {"system:serviceaccounts:shop", true},
		{"system:unauthenticated", false}, {"system:serviceaccounts:tools", false}, {"developers", false},
	} {
		subject := rbacv1.Subject{Kind: "Group", APIGroup: rbacv1.GroupName, Name: tc.name}
		got := rbacSubjects([]rbacv1.Subject{subject, subject}, "shop", root)
		if (len(got) == 1) != tc.want || len(got) > 1 {
			t.Fatalf("%s: %+v", tc.name, got)
		}
	}
	if got := rbacSubjects([]rbacv1.Subject{{Kind: "ServiceAccount", Name: "gizmo"}}, "", root); len(got) != 0 {
		t.Fatal("cluster bindings have no implicit service-account namespace")
	}
}

func TestRBACPodUsesItsAccount(t *testing.T) {
	s, op, _, _ := rbacSetup(t)
	pane := openSynced(t, s, "source: {resource: rel-pods}", 6).Pane
	root, err := s.RelationshipRoot(pane, "rp-gizmo-0")
	if err != nil {
		t.Fatal(err)
	}
	info, _ := s.RowInfo(pane, "rp-gizmo-0")
	jumps, _ := s.Relations(pane, "rp-gizmo-0")
	if !info.RBAC || !jumps.RBAC {
		t.Fatal("pods must offer RBAC in the row and jump menus")
	}
	pod, err := op.GetObject(context.Background(), "", "rel-pods", "shop", "gizmo-0")
	if err != nil {
		t.Fatal(err)
	}
	// Several containers, and no automatically mounted token: this is still
	// the configured account's grant view, not a claim about app credentials.
	pod = pod.DeepCopy()
	_ = unstructured.SetNestedSlice(pod.Object, []any{map[string]any{"name": "app"}, map[string]any{"name": "sidecar"}}, "spec", "containers")
	_ = unstructured.SetNestedField(pod.Object, false, "spec", "automountServiceAccountToken")
	s.opts.Actor = treeActor{Opener: op, get: func(ctx context.Context, c, r, ns, name string) (*unstructured.Unstructured, error) {
		if r == "rel-serviceaccounts" {
			t.Fatal("explaining a pod's grants must not require reading its service account")
		}
		if r == "rel-pods" && name == pod.GetName() {
			return pod.DeepCopy(), nil
		}
		return op.GetObject(ctx, c, r, ns, name)
	}}
	report, err := s.RBAC(pane, root.Object, "", t.Name())
	if err != nil || report.ServiceAccount == nil || report.ServiceAccount.Name != "gizmo" || report.ServiceAccount.Namespace != "shop" || report.Root.Kind != "Pod" || len(report.Grants) != 2 || len(report.Issues) != 0 {
		t.Fatalf("%+v %v", report, err)
	}
	unstructured.RemoveNestedField(pod.Object, "spec", "serviceAccountName")
	report, err = s.RBAC(pane, root.Object, "", t.Name())
	if err != nil || report.ServiceAccount.Name != "default" || report.ServiceAccount.Namespace != "shop" || len(report.Grants) != 1 || len(report.Grants[0].Subjects) != 1 || report.Grants[0].Subjects[0].Kind != "Group" {
		t.Fatalf("default account must receive the namespace group, not gizmo's direct grants: %+v %v", report, err)
	}
	other, err := s.RelationshipRoot(pane, "rp-web-other")
	if err != nil {
		t.Fatal(err)
	}
	report, err = s.RBAC(pane, other.Object, "", t.Name())
	if err != nil || report.ServiceAccount.Namespace != "lab" || len(report.Grants) != 0 {
		t.Fatalf("another namespace must not inherit shop's group grants: %+v %v", report, err)
	}
	root.Object.UID = "old-pod"
	if _, err := s.RBAC(pane, root.Object, "", t.Name()); err == nil || !strings.Contains(err.Error(), "another object") {
		t.Fatal("recreated pod accepted: ", err)
	}
}
