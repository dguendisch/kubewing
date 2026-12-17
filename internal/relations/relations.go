// Package relations derives where the jump menu can go from one object:
// its namespace, its owners (ownerReferences), what it owns, what it refers
// to otherwise (a claim's volume) and its events. Each place
// is a pipeline (source + CEL filter), so the pane it opens looks like one
// the user could have typed. Pure: the bridge resolves kinds to resources
// and does the lookups.
package relations

import (
	"regexp"
	"slices"
	"strconv"
	"strings"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/dguendisch/kubewing/internal/pipeline"
)

// Section groups the jump menu.
type Section string

const (
	SectionNamespace Section = "namespace"
	SectionOwner     Section = "owner"
	SectionOwned     Section = "owned"
	SectionReference Section = "reference"
	SectionEvents    Section = "events"
	// SectionField: the references at the cursor of a YAML view.
	SectionField Section = "field"
	// SectionCandidate: possible pods/workloads behind a field manager.
	SectionCandidate Section = "candidate"
)

// Target is where a jump lands, in the pane's context. Unset fields are
// empty in the new pane (a jump replaces the pane's filters).
type Target struct {
	Resource      string `json:"resource"`
	Namespace     string `json:"namespace,omitempty"` // "" = all
	LabelSelector string `json:"labelSelector,omitempty"`
	FieldSelector string `json:"fieldSelector,omitempty"`
	Filter        string `json:"filter,omitempty"`
	Grep          string `json:"grep,omitempty"`
	HideHealthy   bool   `json:"hideHealthy,omitempty"`
	// Revisions: a rollout history (the pipeline's revisions stage)
	Revisions bool `json:"revisions,omitempty"`
	// RolloutOf names the workload of a rollout history, for the pane's
	// header and title (the filter has only its UID).
	RolloutOf *Named `json:"rolloutOf,omitempty"`
}

// Named is an object by kind and name, for display.
type Named struct {
	Kind string `json:"kind"`
	Name string `json:"name"`
}

// Relation is one jump menu entry.
type Relation struct {
	// ID is stable across lookups (the menu keeps its highlight by it).
	ID      string  `json:"id"`
	Section Section `json:"section"`
	Label   string  `json:"label"`
	// Type is the start of Label that names the resource type ("replicaset"
	// of "replicaset web-7d4", all of "pods"): the menu sets it apart from
	// the name. Empty for labels without one.
	Type string `json:"type,omitempty"`
	Kind string `json:"kind,omitempty"`
	Name string `json:"name,omitempty"`
	// Depth of an owner: 1 = a direct owner, 2 = its owner …
	Depth      int  `json:"depth,omitempty"`
	Controller bool `json:"controller,omitempty"`
	// Target is nil when there is nowhere to go (see Gone).
	Target *Target `json:"target,omitempty"`
	// Count of owned objects; nil = not counted.
	Count *int `json:"count,omitempty"`
	// Gone says why an owner can't be jumped to (deleted, recreated).
	Gone string `json:"gone,omitempty"`
	// Note qualifies an entry that still works (not verified, not counted).
	Note string `json:"note,omitempty"`
	// Places: how many fields refer to this object (shown from 2 on).
	Places int `json:"places,omitempty"`
}

// Quote renders s as a CEL string literal. Go's escapes (\", \\, \n,
// \xHH, \uHHHH …) are all valid in CEL.
func Quote(s string) string { return strconv.Quote(s) }

// NameFilter matches one object by name.
func NameFilter(name string) string { return "o.metadata.name == " + Quote(name) }

// OwnedFilter matches objects owned by uid. Objects without
// ownerReferences don't match (a missing field is no match).
func OwnedFilter(uid string) string {
	return "o.metadata.ownerReferences.exists(r, r.uid == " + Quote(uid) + ")"
}

// FromPipeline is a pane's own pipeline as a target (to re-scope it).
func FromPipeline(p pipeline.Pipeline) Target {
	t := Target{Resource: p.Source.Resource, Namespace: p.Source.Namespace, LabelSelector: p.Source.LabelSelector, FieldSelector: p.Source.FieldSelector}
	var filters []string
	for _, s := range p.Stages {
		switch {
		case s.Filter != "":
			filters = append(filters, s.Filter)
		case s.Grep != "":
			t.Grep = s.Grep
		case s.HideHealthy:
			t.HideHealthy = true
		case s.Revisions:
			t.Revisions = true
		}
	}
	if len(filters) == 1 {
		t.Filter = filters[0]
	} else if len(filters) > 1 {
		t.Filter = "(" + strings.Join(filters, ") && (") + ")"
	}
	if t.Namespace == "*" {
		t.Namespace = ""
	}
	return t
}

// Namespace lists the namespace entries of an object shown in pane p:
// "<plural> in <ns>" (the pane narrowed to it, filters kept; from an
// all-namespaces pane only) and the namespace object (nsResource, as
// resolved by the caller). plural names the pane's resource for the label
// ("pods"). Cluster-scoped objects have none.
func Namespace(obj *unstructured.Unstructured, p pipeline.Pipeline, plural, nsResource string) []Relation {
	ns := obj.GetNamespace()
	if ns == "" {
		return nil
	}
	var out []Relation
	if p.Source.AllNamespaces() && !strings.EqualFold(p.Source.Resource, allResources) {
		t := FromPipeline(p)
		t.Namespace = ns
		out = append(out, Relation{ID: "ns:here", Section: SectionNamespace, Label: plural + " in " + ns, Type: plural, Name: ns, Target: &t})
	}
	out = append(out, Relation{
		ID: "ns:object", Section: SectionNamespace, Label: "namespace object " + ns, Type: "namespace", Kind: "Namespace", Name: ns,
		Target: &Target{Resource: nsResource, Filter: NameFilter(ns)},
	})
	if p.Source.Namespace == ns && strings.EqualFold(p.Source.Resource, allResources) {
		return out // the pane already is everything in ns
	}
	return append(out, AllIn(ns))
}

// allResources is source.AllResources (relations doesn't import source).
const allResources = "all"

// AllIn is the jump to everything in a namespace: a listing of every
// namespaced type there (see source.AllResources).
func AllIn(ns string) Relation {
	return Relation{ID: "ns:all", Section: SectionNamespace, Label: "everything in " + ns, Type: "everything", Name: ns, Target: &Target{Resource: allResources, Namespace: ns}}
}

// Owner is one ownerReference.
type Owner struct {
	APIVersion, Kind, Name, UID string
	Controller                  bool
}

// Owners returns an object's ownerReferences, the controller first.
func Owners(obj *unstructured.Unstructured) []Owner {
	var out []Owner
	for _, r := range obj.GetOwnerReferences() {
		o := Owner{APIVersion: r.APIVersion, Kind: r.Kind, Name: r.Name, UID: string(r.UID), Controller: r.Controller != nil && *r.Controller}
		if o.Controller {
			out = append([]Owner{o}, out...)
		} else {
			out = append(out, o)
		}
	}
	return out
}

// OwnerRelation is the entry for an owner at a depth, without a target
// (the caller resolves its resource and checks it exists).
func OwnerRelation(o Owner, depth int) Relation {
	id := "owner:" + o.UID
	if o.UID == "" {
		id = "owner:" + o.APIVersion + "/" + o.Kind + "/" + o.Name
	}
	kind := strings.ToLower(o.Kind)
	return Relation{ID: id, Section: SectionOwner, Label: kind + " " + o.Name, Type: kind, Kind: o.Kind, Name: o.Name, Depth: depth, Controller: o.Controller}
}

// OwnerTarget is the pane showing one owner.
func OwnerTarget(resource, namespace, name string) *Target {
	return &Target{Resource: resource, Namespace: namespace, Filter: NameFilter(name)}
}

// Child is a kind an object is known to own (or run), and how to find it.
type Child struct {
	APIVersion, Kind string
	// Resource is the conventional resource name, used when the kind can't be resolved.
	Resource      string
	Namespace     string // "" = all
	LabelSelector string
	FieldSelector string
	// OwnerUID is set for direct children: only objects with an
	// ownerReference to it count (a selector can over-match, e.g. other
	// owners with the same labels). Grandchildren go by the selector.
	OwnerUID string
}

// Target is the pane showing the children, as resource.
func (c Child) Target(resource string) *Target {
	t := &Target{Resource: resource, Namespace: c.Namespace, LabelSelector: c.LabelSelector, FieldSelector: c.FieldSelector}
	if c.OwnerUID != "" {
		t.Filter = OwnedFilter(c.OwnerUID)
	}
	return t
}

// Owns reports whether obj counts as one of the children.
func (c Child) Owns(obj *unstructured.Unstructured) bool {
	if c.OwnerUID == "" {
		return true
	}
	for _, r := range obj.GetOwnerReferences() {
		if string(r.UID) == c.OwnerUID {
			return true
		}
	}
	return false
}

// OwnedRelation is the entry for a child kind (resource as resolved).
func OwnedRelation(c Child, resource string) Relation {
	label, _, _ := strings.Cut(resource, ".")
	return Relation{ID: "owned:" + c.APIVersion + "/" + c.Kind, Section: SectionOwned, Label: label, Type: label, Kind: c.Kind, Target: c.Target(resource)}
}

var (
	pods        = Child{APIVersion: "v1", Kind: "Pod", Resource: "pods"}
	replicaSets = Child{APIVersion: "apps/v1", Kind: "ReplicaSet", Resource: "replicasets.apps"}
	jobs        = Child{APIVersion: "batch/v1", Kind: "Job", Resource: "jobs.batch"}
)

// Children lists what obj is known to own, by kind: workloads select their
// replica sets and pods, cron jobs own jobs, nodes run pods, namespaces hold
// pods. Anything else (CRDs) is found by the owned scan.
func Children(obj *unstructured.Unstructured) []Child {
	gv, _ := schema.ParseGroupVersion(obj.GetAPIVersion())
	ns, uid := obj.GetNamespace(), string(obj.GetUID())
	direct := func(c Child) Child {
		c.Namespace, c.OwnerUID = ns, uid
		return c
	}
	sel, hasSel := Selector(obj)
	switch gv.Group + "/" + obj.GetKind() {
	case "apps/Deployment":
		if !hasSel {
			return []Child{direct(replicaSets)}
		}
		rs, p := direct(replicaSets), pods
		rs.LabelSelector, p.Namespace, p.LabelSelector = sel, ns, sel
		return []Child{rs, p}
	case "apps/ReplicaSet", "apps/StatefulSet", "apps/DaemonSet", "batch/Job":
		p := direct(pods)
		p.LabelSelector = sel
		return []Child{p}
	case "batch/CronJob":
		return []Child{direct(jobs)}
	case "/Node":
		p := pods
		p.FieldSelector = "spec.nodeName=" + obj.GetName()
		return []Child{p}
	case "/Service":
		if c, ok := ServicePods(obj); ok {
			return []Child{c}
		}
	case "/Namespace":
		p := pods
		p.Namespace = obj.GetName()
		return []Child{p}
	}
	return nil
}

// ServicePods matches the Service's plain selector map in its own namespace.
// Selectorless and ExternalName services do not select pods.
func ServicePods(obj *unstructured.Unstructured) (Child, bool) {
	typ, _, _ := unstructured.NestedString(obj.Object, "spec", "type")
	sel, _, err := unstructured.NestedStringMap(obj.Object, "spec", "selector")
	if typ == "ExternalName" || err != nil || len(sel) == 0 || obj.GetNamespace() == "" {
		return Child{}, false
	}
	c := pods
	c.Namespace, c.LabelSelector = obj.GetNamespace(), labels.SelectorFromSet(sel).String()
	return c, true
}

// Ref is what an object refers to other than by ownerReferences: one
// object by name (looked up), or the objects a filter matches (counted).
type Ref struct {
	APIVersion, Kind string
	// Resource is the conventional resource name, used when the kind can't be resolved.
	Resource  string
	Namespace string
	// Name of the one object; UID, if known, must match it (else it was recreated).
	Name, UID string
	// Filter matches the objects when there is no Name: a CEL filter, as
	// no field selector covers the field (volume attachments by volume).
	Filter string
	// MetadataOnly: Filter reads metadata only, so counting needs no full objects.
	MetadataOnly bool
	// Missing says why there is nothing to refer to (yet): an unbound claim.
	Missing string
	// Rule is the field rule that found it ("" = derived here); Places
	// counts the fields referring to the same object.
	Rule   string
	Places int
}

var (
	pvs      = Ref{APIVersion: "v1", Kind: "PersistentVolume", Resource: "persistentvolumes"}
	pvcs     = Ref{APIVersion: "v1", Kind: "PersistentVolumeClaim", Resource: "persistentvolumeclaims"}
	nodes    = Ref{APIVersion: "v1", Kind: "Node", Resource: "nodes"}
	attached = Ref{APIVersion: "storage.k8s.io/v1", Kind: "VolumeAttachment", Resource: "volumeattachments.storage.k8s.io"}
)

// AttachmentsFilter matches the volume attachments of persistent volumes.
func AttachmentsFilter(pvs ...string) string {
	if len(pvs) == 1 {
		return "o.spec.source.persistentVolumeName == " + Quote(pvs[0])
	}
	q := make([]string, len(pvs))
	for i, pv := range pvs {
		q[i] = Quote(pv)
	}
	return "o.spec.source.persistentVolumeName in [" + strings.Join(q, ", ") + "]"
}

// NamesFilter matches objects by name.
func NamesFilter(names ...string) string {
	if len(names) == 1 {
		return NameFilter(names[0])
	}
	q := make([]string, len(names))
	for i, n := range names {
		q[i] = Quote(n)
	}
	return "o.metadata.name in [" + strings.Join(q, ", ") + "]"
}

// References lists what obj refers to, by kind: a claim its volume and the
// volume's attachments (straight there, not via the volume), a volume its
// claim and attachments, an attachment its volume and node, a pod its
// claims and a stateful set the claims of its volumeClaimTemplates
// (PodVolumes and StatefulSetVolumes go on from them once they are read).
func References(obj *unstructured.Unstructured) []Ref {
	gv, _ := schema.ParseGroupVersion(obj.GetAPIVersion())
	str := func(path ...string) string {
		s, _, _ := unstructured.NestedString(obj.Object, path...)
		return s
	}
	var out []Ref
	switch gv.Group + "/" + obj.GetKind() {
	case "/Pod":
		return podClaims(obj)
	case "apps/StatefulSet":
		if re := stsClaims(obj); re != "" {
			r := pvcs
			r.Namespace, r.Filter, r.MetadataOnly = obj.GetNamespace(), "o.metadata.name.matches("+Quote(re)+")", true
			return []Ref{r}
		}
		return nil
	case "/PersistentVolumeClaim":
		pv := str("spec", "volumeName")
		if pv == "" {
			r := pvs
			r.Missing = "not bound"
			return []Ref{r}
		}
		r, a := pvs, attached
		r.Name, a.Filter = pv, AttachmentsFilter(pv)
		return []Ref{r, a}
	case "/PersistentVolume":
		if name := str("spec", "claimRef", "name"); name != "" {
			r := pvcs
			r.Namespace, r.Name, r.UID = str("spec", "claimRef", "namespace"), name, str("spec", "claimRef", "uid")
			out = append(out, r)
		}
		a := attached
		a.Filter = AttachmentsFilter(obj.GetName())
		return append(out, a)
	case "storage.k8s.io/VolumeAttachment":
		if pv := str("spec", "source", "persistentVolumeName"); pv != "" {
			r := pvs
			r.Name = pv
			out = append(out, r)
		}
		if node := str("spec", "nodeName"); node != "" {
			r := nodes
			r.Name = node
			out = append(out, r)
		}
	}
	return out
}

// podClaims are the claims a pod's volumes use, in volume order: named
// ones, and the claims of ephemeral volumes ("<pod>-<volume>").
func podClaims(pod *unstructured.Unstructured) []Ref {
	vols, _, _ := unstructured.NestedSlice(pod.Object, "spec", "volumes")
	var out []Ref
	seen := map[string]bool{}
	for _, v := range vols {
		vm, _ := v.(map[string]any)
		name, _, _ := unstructured.NestedString(vm, "persistentVolumeClaim", "claimName")
		if _, eph := vm["ephemeral"]; eph && name == "" {
			if vn, _, _ := unstructured.NestedString(vm, "name"); vn != "" {
				name = pod.GetName() + "-" + vn
			}
		}
		if name == "" || seen[name] {
			continue
		}
		seen[name] = true
		r := pvcs
		r.Namespace, r.Name = pod.GetNamespace(), name
		out = append(out, r)
	}
	return out
}

// stsClaims is the pattern of a stateful set's claim names, as the
// controller names them: "<template>-<set>-<ordinal>". Every ordinal, so
// the claims scaled-down replicas leave behind (retained by default) count
// too. "" without volumeClaimTemplates.
func stsClaims(sts *unstructured.Unstructured) string {
	tmpls, _, _ := unstructured.NestedSlice(sts.Object, "spec", "volumeClaimTemplates")
	var names []string
	for _, t := range tmpls {
		tm, _ := t.(map[string]any)
		if n, _, _ := unstructured.NestedString(tm, "metadata", "name"); n != "" {
			names = append(names, regexp.QuoteMeta(n))
		}
	}
	if len(names) == 0 {
		return ""
	}
	return "^(" + strings.Join(names, "|") + ")-" + regexp.QuoteMeta(sts.GetName()) + "-[0-9]+$"
}

// StatefulSetVolumes is a stateful set's claims as a set, then (claims:
// those of its namespace, full objects) the volumes bound to them and
// their attachments, both as sets: a replica each would crowd the menu.
func StatefulSetVolumes(sts *unstructured.Unstructured, claims []*unstructured.Unstructured) []Ref {
	out := References(sts)
	if len(out) == 0 {
		return nil
	}
	re := regexp.MustCompile(stsClaims(sts))
	var bound []string
	for _, c := range claims {
		if !re.MatchString(c.GetName()) {
			continue
		}
		if pv, _, _ := unstructured.NestedString(c.Object, "spec", "volumeName"); pv != "" {
			bound = append(bound, pv)
		}
	}
	if len(bound) == 0 {
		return out
	}
	slices.Sort(bound)
	v, a := pvs, attached
	v.Filter, v.MetadataOnly = NamesFilter(bound...), true
	a.Filter = AttachmentsFilter(bound...)
	return append(out, v, a)
}

// PodVolumes is a pod's claims as read (claims: those of its namespace,
// full objects), each followed by its bound volume, then the attachments
// of all those volumes. A claim that isn't there is missing (a pod pending
// on it); an unbound one has no volume entry (its own menu says why).
func PodVolumes(pod *unstructured.Unstructured, claims []*unstructured.Unstructured) []Ref {
	byName := map[string]*unstructured.Unstructured{}
	for _, c := range claims {
		byName[c.GetName()] = c
	}
	var out []Ref
	var bound []string
	for _, r := range podClaims(pod) {
		c, ok := byName[r.Name]
		if !ok {
			r.Missing = "missing"
			out = append(out, r)
			continue
		}
		r.UID = string(c.GetUID())
		out = append(out, r)
		if pv, _, _ := unstructured.NestedString(c.Object, "spec", "volumeName"); pv != "" {
			v := pvs
			v.Name = pv
			out = append(out, v)
			bound = append(bound, pv)
		}
	}
	if len(bound) > 0 {
		a := attached
		a.Filter = AttachmentsFilter(bound...)
		out = append(out, a)
	}
	return out
}

// Target is the pane showing the referenced object(s), as resource.
func (r Ref) Target(resource string) *Target {
	if r.Name != "" {
		return &Target{Resource: resource, Namespace: r.Namespace, Filter: NameFilter(r.Name)}
	}
	return &Target{Resource: resource, Namespace: r.Namespace, Filter: r.Filter}
}

// RefRelation is the entry for a reference (resource as resolved), without
// a target (the caller checks or counts first): one object is labeled by
// kind and name (a missing one by kind), a set by its resource.
func RefRelation(r Ref, resource string) Relation {
	id := "ref:" + r.APIVersion + "/" + r.Kind
	label, _, _ := strings.Cut(resource, ".")
	typ := label
	switch {
	case r.Name != "":
		id += "/" + r.Namespace + "/" + r.Name
		typ = strings.ToLower(r.Kind)
		label = typ + " " + r.Name
	case r.Missing != "":
		typ = strings.ToLower(r.Kind)
		label = typ
	}
	rel := Relation{ID: id, Section: SectionReference, Label: label, Type: typ, Kind: r.Kind, Name: r.Name, Gone: r.Missing}
	if r.Places > 1 {
		rel.Places = r.Places
	}
	return rel
}

// Selector returns spec.selector as a selector string (matchExpressions
// too). ok is false without one, or for an empty selector (it would match
// everything).
func Selector(obj *unstructured.Unstructured) (string, bool) {
	m, found, err := unstructured.NestedMap(obj.Object, "spec", "selector")
	if err != nil || !found {
		return "", false
	}
	var ls metav1.LabelSelector
	if err := runtime.DefaultUnstructuredConverter.FromUnstructured(m, &ls); err != nil {
		return "", false
	}
	s, err := metav1.LabelSelectorAsSelector(&ls)
	if err != nil || s.Empty() {
		return "", false
	}
	return s.String(), true
}

// ScaleSelector reads the label selector a custom resource's scale
// subresource points at (labelSelectorPath, e.g. ".status.selector"): the
// pods it scales. Only plain dot paths are understood.
func ScaleSelector(obj *unstructured.Unstructured, path string) (string, bool) {
	path = strings.TrimPrefix(path, ".")
	if path == "" || strings.ContainsAny(path, "[]*@") {
		return "", false
	}
	s, found, err := unstructured.NestedString(obj.Object, strings.Split(path, ".")...)
	if err != nil || !found || strings.TrimSpace(s) == "" {
		return "", false
	}
	return s, true
}

// ScanRelation is an owned scan's entry for one resource type.
func ScanRelation(resource, kind, namespace, uid string, count int) Relation {
	label, _, _ := strings.Cut(resource, ".")
	return Relation{
		ID: "scan:" + resource, Section: SectionOwned, Label: label, Type: label, Kind: kind, Count: &count,
		Target: &Target{Resource: resource, Namespace: namespace, Filter: OwnedFilter(uid)},
	}
}

// Events is the pane listing an object's events (eventResource as
// resolved, core v1), by the involved object's kind and name. Not by UID:
// the kubelet records a node's events with the node's name as its UID, so
// a UID match would miss them (kubectl describe makes the same exception).
// A namespaced object's events are in its namespace; a cluster-scoped
// object's land in "default" or elsewhere, so all namespaces.
func Events(obj *unstructured.Unstructured, eventResource string) Target {
	return Target{
		Resource:      eventResource,
		Namespace:     obj.GetNamespace(),
		FieldSelector: "involvedObject.kind=" + obj.GetKind() + ",involvedObject.name=" + obj.GetName(),
	}
}

// Workload is a workload whose revisions make its rollout history.
type Workload struct {
	Kind, Namespace, Name, UID string
}

// RolloutKind is the kind of a workload's revisions: a Deployment's
// ReplicaSets, a StatefulSet's or DaemonSet's ControllerRevisions.
func (w Workload) RolloutKind() string {
	if w.Kind == "Deployment" {
		return "ReplicaSet"
	}
	return "ControllerRevision"
}

// Rollout is the pane showing a workload's rollout history: its revisions
// (resource, as resolved), the newest first (the pane's default sort).
func Rollout(w Workload, resource string) Target {
	return Target{Resource: resource, Namespace: w.Namespace, Filter: OwnedFilter(w.UID), Revisions: true, RolloutOf: &Named{Kind: w.Kind, Name: w.Name}}
}

// RolloutOwner is the workload whose rollout history a row is part of:
// the row itself (an apps/v1 Deployment, StatefulSet or DaemonSet), or
// its controller among them. A pod's replica set, or a replica set, has
// the deployment as its controller in turn: via is set then, and the
// caller looks it up for its owner. ok false: no rollout history.
func RolloutOwner(obj *unstructured.Unstructured) (w Workload, via *Owner, ok bool) {
	gv, _ := schema.ParseGroupVersion(obj.GetAPIVersion())
	self := Workload{Kind: obj.GetKind(), Namespace: obj.GetNamespace(), Name: obj.GetName(), UID: string(obj.GetUID())}
	if gv.Group == "apps" {
		switch obj.GetKind() {
		case "Deployment", "StatefulSet", "DaemonSet":
			return self, nil, true
		}
	}
	c, ok := controllerOf(obj)
	if !ok {
		return Workload{}, nil, false
	}
	owner := Workload{Kind: c.Kind, Namespace: obj.GetNamespace(), Name: c.Name, UID: c.UID}
	switch {
	case c.Kind == "Deployment" && (gv.Group == "apps" && obj.GetKind() == "ReplicaSet"):
		return owner, nil, true
	case c.Kind == "StatefulSet" || c.Kind == "DaemonSet":
		// a pod or a controller revision
		return owner, nil, true
	case c.Kind == "ReplicaSet" && obj.GetKind() == "Pod" && gv.Group == "":
		return Workload{}, &c, true
	}
	return Workload{}, nil, false
}

// DeploymentOf is the deployment controlling a replica set, read from its
// owner references only: a metadata lookup's object is typed as
// meta.k8s.io PartialObjectMetadata, not as a ReplicaSet.
func DeploymentOf(rs *unstructured.Unstructured) (Workload, bool) {
	c, ok := controllerOf(rs)
	if !ok || c.Kind != "Deployment" {
		return Workload{}, false
	}
	return Workload{Kind: c.Kind, Namespace: rs.GetNamespace(), Name: c.Name, UID: c.UID}, true
}

// controllerOf is obj's controller among the apps/v1 workloads.
func controllerOf(obj *unstructured.Unstructured) (Owner, bool) {
	for _, r := range obj.GetOwnerReferences() {
		gv, _ := schema.ParseGroupVersion(r.APIVersion)
		if r.Controller != nil && *r.Controller && gv.Group == "apps" {
			return Owner{APIVersion: r.APIVersion, Kind: r.Kind, Name: r.Name, UID: string(r.UID), Controller: true}, true
		}
	}
	return Owner{}, false
}
