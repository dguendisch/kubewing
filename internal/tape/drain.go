package tape

import (
	"context"
	"fmt"
	"io"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"

	"github.com/dguendisch/kubewing/internal/source"
)

// EvictAfterAnnotation makes Drain take that long (a duration) to evict
// the pod, as a pod terminating gracefully would.
const EvictAfterAnnotation = "e2e.kubewing/evict-after"

// Drain implements source.Actor with kubectl drain's logic (source.RunDrain)
// on the tapes: the node cordoned through Patch, the pods of every tape
// scheduled to it evicted by deleting them (running replays see them go).
func (o *Opener) Drain(ctx context.Context, cluster, node string, do source.DrainOptions, out io.Writer) error {
	return source.RunDrain(ctx, tapeDrain{o: o, cluster: cluster}, node, do, out)
}

type tapeDrain struct {
	o       *Opener
	cluster string
}

func (d tapeDrain) Cordon(ctx context.Context, node string) (bool, error) {
	n, _, ok := d.o.current("", node)
	if !ok || n.GetKind() != "Node" {
		return false, fmt.Errorf("nodes %q not found", node)
	}
	if u, _, _ := unstructured.NestedBool(n.Object, "spec", "unschedulable"); u {
		return true, nil
	}
	_, err := d.o.Patch(ctx, d.cluster, source.Resolved{Kind: "Node"}, "", node, []byte(`{"spec":{"unschedulable":true}}`), false)
	return false, err
}

func (d tapeDrain) PodsOn(_ context.Context, node string) ([]corev1.Pod, error) {
	seen := map[*Tape]bool{}
	var out []corev1.Pod
	for name, t := range d.o.Tapes {
		if seen[t] {
			continue
		}
		seen[t] = true
		for _, u := range d.o.state(name) {
			if n, _, _ := unstructured.NestedString(u.Object, "spec", "nodeName"); u.GetKind() != "Pod" || u.GetAPIVersion() != "v1" || n != node {
				continue
			}
			var p corev1.Pod
			if err := runtime.DefaultUnstructuredConverter.FromUnstructured(u.Object, &p); err != nil {
				return nil, err
			}
			out = append(out, p)
		}
	}
	return out, nil
}

func (d tapeDrain) Evict(ctx context.Context, p *corev1.Pod, _ source.DrainOptions) error {
	if wait, _ := time.ParseDuration(p.Annotations[EvictAfterAnnotation]); wait > 0 {
		select {
		case <-time.After(wait):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	return d.o.Delete(ctx, d.cluster, source.Resolved{Kind: "Pod"}, p.Namespace, p.Name, p.UID, source.DeleteOptions{})
}

func (d tapeDrain) PodGone(_ context.Context, p *corev1.Pod) (bool, error) {
	cur, _, ok := d.o.current(p.Namespace, p.Name)
	return !ok || cur.GetUID() != p.UID, nil
}
