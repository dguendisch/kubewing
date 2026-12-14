package source

import (
	"context"
	"errors"
	"fmt"
	"io"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	policyv1 "k8s.io/api/policy/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/fields"
	k8stypes "k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes"
)

// DrainOptions are kubectl drain's flags.
type DrainOptions struct {
	// IgnoreDaemonSets: --ignore-daemonsets (their pods stay; else they stop the drain).
	IgnoreDaemonSets bool `json:"ignoreDaemonSets,omitempty"`
	// DeleteEmptyDirData: --delete-emptydir-data (pods with an emptyDir lose its data; else they stop the drain).
	DeleteEmptyDirData bool `json:"deleteEmptyDirData,omitempty"`
	// Force: --force (pods no controller recreates go too; else they stop the drain).
	Force bool `json:"force,omitempty"`
	// DisableEviction: --disable-eviction (pods are deleted, bypassing PodDisruptionBudgets).
	DisableEviction bool `json:"disableEviction,omitempty"`
	// GracePeriod: --grace-period in seconds; nil = each pod's own.
	GracePeriod *int64 `json:"gracePeriod,omitempty"`
	// Timeout: --timeout in seconds; 0 = none.
	Timeout int64 `json:"timeout,omitempty"`
}

// DrainTarget is what a drain does on a cluster (RunDrain decides what).
type DrainTarget interface {
	// Cordon marks the node unschedulable; already: it was.
	Cordon(ctx context.Context, node string) (already bool, err error)
	// PodsOn lists the pods scheduled to the node.
	PodsOn(ctx context.Context, node string) ([]corev1.Pod, error)
	// Evict evicts a pod (deletes it with o.DisableEviction), with o's
	// grace period and the pod's UID as a precondition. A PodDisruptionBudget
	// refusing it is TooManyRequests (apierrors.IsTooManyRequests).
	Evict(ctx context.Context, p *corev1.Pod, o DrainOptions) error
	// PodGone reports whether the pod is gone (or replaced by one of the same name).
	PodGone(ctx context.Context, p *corev1.Pod) (bool, error)
}

// Drain's waits; tests shorten them.
var (
	// DrainRetry is the wait after a PodDisruptionBudget refused an eviction (kubectl's).
	DrainRetry = 5 * time.Second
	// DrainPoll is how often a drain looks whether an evicted pod is gone.
	DrainPoll = time.Second
)

// RunDrain is kubectl drain: the node cordoned, its pods filtered
// (DrainFilter: one that may not go fails the drain before any is
// evicted), then all evicted at once, each retried while a
// PodDisruptionBudget refuses it, and waited for until gone. Its lines go
// to out as kubectl prints them.
func RunDrain(ctx context.Context, t DrainTarget, node string, o DrainOptions, out io.Writer) error {
	out = &syncWriter{w: out}
	if o.Timeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, time.Duration(o.Timeout)*time.Second)
		defer cancel()
	}
	already, err := t.Cordon(ctx, node)
	if err != nil {
		return err
	}
	if already {
		fmt.Fprintf(out, "node/%s already cordoned\n", node)
	} else {
		fmt.Fprintf(out, "node/%s cordoned\n", node)
	}
	pods, err := t.PodsOn(ctx, node)
	if err != nil {
		return err
	}
	keep, warnings, errs := DrainFilter(pods, o)
	if len(errs) > 0 {
		return fmt.Errorf("unable to drain node %q: %s", node, strings.Join(errs, "; "))
	}
	if len(warnings) > 0 {
		fmt.Fprintf(out, "Warning: %s\n", strings.Join(warnings, "; "))
	}
	verb, done := "evicting", "evicted"
	if o.DisableEviction {
		verb, done = "deleting", "deleted"
	}
	errc := make(chan error, len(keep))
	var wg sync.WaitGroup
	for i := range keep {
		p := &keep[i]
		wg.Go(func() {
			if err := evictAndWait(ctx, t, p, o, verb, out); err != nil {
				errc <- err
				return
			}
			fmt.Fprintf(out, "pod/%s %s\n", p.Name, done)
		})
	}
	wg.Wait()
	close(errc)
	var failed []error
	for err := range errc {
		failed = append(failed, err)
	}
	if len(failed) > 0 {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return fmt.Errorf("unable to drain node %q: not done within %ds", node, o.Timeout)
		}
		return fmt.Errorf("unable to drain node %q: %w", node, errors.Join(failed...))
	}
	fmt.Fprintf(out, "node/%s drained\n", node)
	return nil
}

func evictAndWait(ctx context.Context, t DrainTarget, p *corev1.Pod, o DrainOptions, verb string, out io.Writer) error {
	for {
		fmt.Fprintf(out, "%s pod %s/%s\n", verb, p.Namespace, p.Name)
		err := t.Evict(ctx, p, o)
		// Conflict: the UID precondition failed, the pod was replaced under
		// the same name (a StatefulSet's) and the listed one is gone
		if err == nil || apierrors.IsNotFound(err) || apierrors.IsConflict(err) {
			break
		}
		if !apierrors.IsTooManyRequests(err) {
			return fmt.Errorf("%s pod %s/%s: %w", verb, p.Namespace, p.Name, err)
		}
		fmt.Fprintf(out, "error when evicting pods/%q -n %q (will retry after %v): %v\n", p.Name, p.Namespace, DrainRetry, err)
		if sleep(ctx, DrainRetry); ctx.Err() != nil {
			return ctx.Err()
		}
	}
	for {
		gone, err := t.PodGone(ctx, p)
		if err != nil {
			return fmt.Errorf("waiting for pod %s/%s to go: %w", p.Namespace, p.Name, err)
		}
		if gone {
			return nil
		}
		if sleep(ctx, DrainPoll); ctx.Err() != nil {
			return ctx.Err()
		}
	}
}

// DrainFilter is kubectl drain's pod filter, its filters in kubectl's
// order (the first that keeps a pod decides): DaemonSet pods stay with
// IgnoreDaemonSets, else they fail the drain; mirror pods stay; pods with
// an emptyDir go with DeleteEmptyDirData, pods without a controller with
// Force (finished ones always), else they fail it. What goes with a
// warning, or fails, is said once per reason, with its pods.
func DrainFilter(pods []corev1.Pod, o DrainOptions) (keep []corev1.Pod, warnings, errs []string) {
	type reason struct {
		text string
		fail bool
	}
	var order []reason
	by := map[reason][]string{}
	note := func(r reason, p corev1.Pod) {
		if _, ok := by[r]; !ok {
			order = append(order, r)
		}
		by[r] = append(by[r], p.Namespace+"/"+p.Name)
	}
	for _, p := range pods {
		finished := p.Status.Phase == corev1.PodSucceeded || p.Status.Phase == corev1.PodFailed
		ctrl := metav1.GetControllerOf(&p)
		switch {
		case ctrl != nil && ctrl.Kind == "DaemonSet":
			if o.IgnoreDaemonSets {
				note(reason{text: "ignoring DaemonSet-managed Pods"}, p)
			} else {
				note(reason{text: "cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore)", fail: true}, p)
			}
			continue
		case p.Annotations[corev1.MirrorPodAnnotationKey] != "":
			continue
		}
		var last *reason
		if !finished && hasEmptyDir(p) {
			if !o.DeleteEmptyDirData {
				note(reason{text: "cannot delete Pods with local storage (use --delete-emptydir-data to override)", fail: true}, p)
				continue
			}
			last = &reason{text: "deleting Pods with local storage"}
		}
		if !finished && ctrl == nil {
			if !o.Force {
				note(reason{text: "cannot delete Pods that declare no controller (use --force to override)", fail: true}, p)
				continue
			}
			last = &reason{text: "deleting Pods that declare no controller"}
		}
		if last != nil {
			note(*last, p)
		}
		keep = append(keep, p)
	}
	for _, r := range order {
		line := r.text + ": " + strings.Join(by[r], ", ")
		if r.fail {
			errs = append(errs, line)
		} else {
			warnings = append(warnings, line)
		}
	}
	return keep, warnings, errs
}

func hasEmptyDir(p corev1.Pod) bool {
	for _, v := range p.Spec.Volumes {
		if v.EmptyDir != nil {
			return true
		}
	}
	return false
}

// Drain implements Actor.
func (o *ClusterOpener) Drain(ctx context.Context, cluster, node string, do DrainOptions, out io.Writer) error {
	c, err := o.cluster(cluster)
	if err != nil {
		return err
	}
	cs, err := kubernetes.NewForConfigAndClient(c.Config, c.http)
	if err != nil {
		return err
	}
	return RunDrain(ctx, clusterDrain{cs}, node, do, out)
}

// clusterDrain drains through the API: the policy/v1 eviction subresource,
// or a delete.
type clusterDrain struct{ cs kubernetes.Interface }

func (d clusterDrain) Cordon(ctx context.Context, node string) (bool, error) {
	n, err := d.cs.CoreV1().Nodes().Get(ctx, node, metav1.GetOptions{})
	if err != nil {
		return false, err
	}
	if n.Spec.Unschedulable {
		return true, nil
	}
	patch := fmt.Appendf(nil, `{"metadata":{"uid":%q},"spec":{"unschedulable":true}}`, n.UID)
	_, err = d.cs.CoreV1().Nodes().Patch(ctx, node, k8stypes.MergePatchType, patch, metav1.PatchOptions{FieldManager: "kubewing"})
	return false, err
}

func (d clusterDrain) PodsOn(ctx context.Context, node string) ([]corev1.Pod, error) {
	opts := metav1.ListOptions{FieldSelector: fields.OneTermEqualSelector("spec.nodeName", node).String(), Limit: 500}
	var out []corev1.Pod
	for {
		l, err := d.cs.CoreV1().Pods(metav1.NamespaceAll).List(ctx, opts)
		if err != nil {
			return nil, err
		}
		out = append(out, l.Items...)
		if l.Continue == "" {
			return out, nil
		}
		opts.Continue = l.Continue
	}
}

func (d clusterDrain) Evict(ctx context.Context, p *corev1.Pod, o DrainOptions) error {
	del := metav1.DeleteOptions{GracePeriodSeconds: o.GracePeriod, Preconditions: &metav1.Preconditions{UID: &p.UID}}
	if o.DisableEviction {
		return d.cs.CoreV1().Pods(p.Namespace).Delete(ctx, p.Name, del)
	}
	return d.cs.PolicyV1().Evictions(p.Namespace).Evict(ctx, &policyv1.Eviction{
		ObjectMeta: metav1.ObjectMeta{Name: p.Name, Namespace: p.Namespace}, DeleteOptions: &del,
	})
}

func (d clusterDrain) PodGone(ctx context.Context, p *corev1.Pod) (bool, error) {
	cur, err := d.cs.CoreV1().Pods(p.Namespace).Get(ctx, p.Name, metav1.GetOptions{})
	if apierrors.IsNotFound(err) {
		return true, nil
	}
	if err != nil {
		return false, err
	}
	return cur.UID != p.UID, nil
}
