package bridge

import (
	"context"
	"fmt"
	"sort"
	"strings"
	"sync"
	"unicode/utf8"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/dguendisch/kubewing/internal/relations"
)

// A field manager is a client-supplied string, not an object reference.
// Search only on request, with metadata; every result remains a candidate.
var managerKinds = []struct{ apiVersion, kind string }{
	{"apps/v1", "Deployment"}, {"apps/v1", "StatefulSet"}, {"apps/v1", "DaemonSet"},
	{"apps/v1", "ReplicaSet"}, {"batch/v1", "CronJob"}, {"batch/v1", "Job"}, {"v1", "Pod"},
}

const managerResultLimit = 80

type managerObject struct {
	obj      *unstructured.Unstructured
	resource string
	kind     string
	version  string
	reason   string
}

func managerMatch(obj *unstructured.Unstructured, managers []string) string {
	labels := obj.GetLabels()
	for _, manager := range managers {
		if obj.GetName() == manager {
			return fmt.Sprintf("name matches %q", manager)
		}
		for _, key := range []string{"app.kubernetes.io/name", "app.kubernetes.io/component", "app", "component", "k8s-app"} {
			if labels[key] == manager {
				return fmt.Sprintf("label %s=%s", key, manager)
			}
		}
	}
	return ""
}

// ManagerRelations finds pods/workloads whose name or component labels
// match a line's managers, plus their verified controller families. It
// never infers identity from a substring or guesses a pod-name suffix.
func (s *Service) ManagerRelations(paneID, key string, managers []string) (Relations, error) {
	if len(managers) == 0 || len(managers) > 16 {
		return Relations{}, fmt.Errorf("choose between 1 and 16 field managers")
	}
	for _, manager := range managers {
		if strings.TrimSpace(manager) == "" || utf8.RuneCountInString(manager) > 128 {
			return Relations{}, fmt.Errorf("invalid field manager name")
		}
	}
	rel, err := s.relator()
	if err != nil {
		return Relations{}, err
	}
	pn, err := s.pane(paneID)
	if err != nil {
		return Relations{}, err
	}
	pn.mu.Lock()
	_, exists := pn.view.Item(key)
	cluster := pn.p.Source.Cluster
	pn.mu.Unlock()
	if !exists {
		return Relations{}, fmt.Errorf("object %s not found", key)
	}
	ctx, cancel := context.WithTimeout(context.Background(), relationWait)
	defer cancel()

	// Each kind has its own slot: bounded parallel lists, deterministic output.
	lists := make([][]managerObject, len(managerKinds))
	failures := make([]string, len(managerKinds))
	var wg sync.WaitGroup
	for i, typ := range managerKinds {
		wg.Go(func() {
			resource, _, err := rel.ResolveKind(cluster, typ.apiVersion, typ.kind)
			if err != nil {
				failures[i] = shortErr(err)
				return
			}
			items, err := rel.ListMetadata(ctx, cluster, resource, "", "", "")
			if err != nil {
				failures[i] = shortErr(err)
				return
			}
			for _, obj := range items {
				lists[i] = append(lists[i], managerObject{obj: obj, resource: resource, kind: typ.kind, version: typ.apiVersion, reason: managerMatch(obj, managers)})
			}
		})
	}
	wg.Wait()
	var objects []managerObject
	for _, list := range lists {
		objects = append(objects, list...)
	}
	matchManagerFamilies(objects)

	out := Relations{Kind: "manager", Name: strings.Join(managers, ", "), Candidates: true, Items: []relations.Relation{}}
	// Workloads first, then pods; stable namespace/name order within each kind.
	sort.SliceStable(objects, func(i, j int) bool {
		a, b := objects[i], objects[j]
		if a.kind != b.kind {
			if a.kind == "Pod" || b.kind == "Pod" {
				return b.kind == "Pod"
			}
			return a.kind < b.kind
		}
		return a.obj.GetNamespace()+"/"+a.obj.GetName() < b.obj.GetNamespace()+"/"+b.obj.GetName()
	})
	matched := 0
	for _, o := range objects {
		if o.reason == "" {
			continue
		}
		matched++
		if matched > managerResultLimit {
			continue
		}
		ns, name := o.obj.GetNamespace(), o.obj.GetName()
		kind := strings.ToLower(o.kind)
		target := relations.OwnerTarget(o.resource, ns, name)
		// A replacement under the same name is a different candidate.
		if uid := o.obj.GetUID(); uid != "" {
			target.Filter += " && o.metadata.uid == " + relations.Quote(string(uid))
		}
		out.Items = append(out.Items, relations.Relation{
			ID: "manager:" + o.resource + "/" + ns + "/" + name, Section: relations.SectionCandidate,
			Label: kind + " " + ns + "/" + name, Type: kind, Kind: o.kind, Name: name, Target: target, Note: o.reason,
		})
	}
	if matched == 0 {
		out.Items = append(out.Items, relations.Relation{ID: "manager:none", Section: relations.SectionCandidate, Label: "no matching pods or workloads", Gone: "may use another name or run outside this cluster"})
	}
	if matched > managerResultLimit {
		out.Items = append(out.Items, relations.Relation{ID: "manager:limit", Section: relations.SectionCandidate, Label: fmt.Sprintf("showing %d of %d candidates", managerResultLimit, matched), Gone: "more matches omitted"})
	}
	for i, failure := range failures {
		if failure != "" {
			out.Items = append(out.Items, relations.Relation{ID: "manager:error:" + managerKinds[i].kind, Section: relations.SectionCandidate, Label: managerKinds[i].kind + " lookup incomplete", Gone: failure})
		}
	}
	return out, nil
}

// Follow controller edges in either direction, checking UID, namespace,
// kind and group. A matching Deployment reaches its ReplicaSets and pods;
// a pod with a component label reaches its controller even if unnamed.
// One queue visit per object bounds cycles and avoids scanning unrelated
// ownerReferences (for example a shared namespace owner).
func matchManagerFamilies(objects []managerObject) {
	byUID := map[string]int{}
	for i, o := range objects {
		if uid := string(o.obj.GetUID()); uid != "" {
			byUID[uid] = i
		}
	}
	type edge struct {
		to int
		up bool
	}
	edges := make([][]edge, len(objects))
	var queue []int
	for i, o := range objects {
		if o.reason != "" {
			queue = append(queue, i)
		}
		for _, owner := range o.obj.GetOwnerReferences() {
			j, ok := byUID[string(owner.UID)]
			if !ok || owner.Controller == nil || !*owner.Controller {
				continue
			}
			parent := objects[j]
			if parent.obj.GetNamespace() != o.obj.GetNamespace() || parent.obj.GetName() != owner.Name || parent.kind != owner.Kind || schema.FromAPIVersionAndKind(parent.version, parent.kind).Group != schema.FromAPIVersionAndKind(owner.APIVersion, owner.Kind).Group {
				continue
			}
			edges[i] = append(edges[i], edge{j, true})
			edges[j] = append(edges[j], edge{i, false})
		}
	}
	for head := 0; head < len(queue); head++ {
		from := queue[head]
		o := objects[from]
		for _, e := range edges[from] {
			if objects[e.to].reason != "" {
				continue
			}
			via := "controlled by "
			if e.up {
				via = "controller of "
			}
			objects[e.to].reason = via + strings.ToLower(o.kind) + " " + o.obj.GetName()
			queue = append(queue, e.to)
		}
	}
}
