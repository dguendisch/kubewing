package source

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"
	k8stypes "k8s.io/apimachinery/pkg/types"
)

func drainPod(name, owner string, mod func(*corev1.Pod)) corev1.Pod {
	p := corev1.Pod{ObjectMeta: metav1.ObjectMeta{Namespace: "ns", Name: name, UID: k8stypes.UID("u-" + name)}, Status: corev1.PodStatus{Phase: corev1.PodRunning}}
	if owner != "" {
		yes := true
		p.OwnerReferences = []metav1.OwnerReference{{Kind: owner, Name: "o", Controller: &yes}}
	}
	if mod != nil {
		mod(&p)
	}
	return p
}

func withEmptyDir(p *corev1.Pod) {
	p.Spec.Volumes = []corev1.Volume{{Name: "v", VolumeSource: corev1.VolumeSource{EmptyDir: &corev1.EmptyDirVolumeSource{}}}}
}

func TestDrainFilter(t *testing.T) {
	pods := []corev1.Pod{
		drainPod("web", "ReplicaSet", nil),
		drainPod("agent", "DaemonSet", nil),
		drainPod("mirror", "", func(p *corev1.Pod) { p.Annotations = map[string]string{corev1.MirrorPodAnnotationKey: "x"} }),
		drainPod("cache", "ReplicaSet", withEmptyDir),
		drainPod("bare", "", nil),
		drainPod("done", "", func(p *corev1.Pod) { p.Status.Phase = corev1.PodSucceeded; withEmptyDir(p) }),
		drainPod("both", "", withEmptyDir),
	}
	names := func(ps []corev1.Pod) string {
		var out []string
		for _, p := range ps {
			out = append(out, p.Name)
		}
		return strings.Join(out, ",")
	}
	for _, c := range []struct {
		name               string
		o                  DrainOptions
		keep, warn, errors string
	}{
		{
			name: "kubectl's defaults", keep: "web,done",
			errors: "cannot delete DaemonSet-managed Pods (use --ignore-daemonsets to ignore): ns/agent|" +
				"cannot delete Pods with local storage (use --delete-emptydir-data to override): ns/cache, ns/both|" +
				"cannot delete Pods that declare no controller (use --force to override): ns/bare",
		},
		{
			name: "the dialog's defaults", o: DrainOptions{IgnoreDaemonSets: true, DeleteEmptyDirData: true}, keep: "web,cache,done",
			warn:   "ignoring DaemonSet-managed Pods: ns/agent|deleting Pods with local storage: ns/cache",
			errors: "cannot delete Pods that declare no controller (use --force to override): ns/bare, ns/both",
		},
		{
			name: "everything", o: DrainOptions{IgnoreDaemonSets: true, DeleteEmptyDirData: true, Force: true}, keep: "web,cache,bare,done,both",
			// a pod both filters warn about is said once, by the last (as kubectl does)
			warn: "ignoring DaemonSet-managed Pods: ns/agent|deleting Pods with local storage: ns/cache|deleting Pods that declare no controller: ns/bare, ns/both",
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			keep, warn, errs := DrainFilter(pods, c.o)
			if got := names(keep); got != c.keep {
				t.Errorf("keep %s, want %s", got, c.keep)
			}
			if got := strings.Join(warn, "|"); got != c.warn {
				t.Errorf("warnings\n%s\nwant\n%s", got, c.warn)
			}
			if got := strings.Join(errs, "|"); got != c.errors {
				t.Errorf("errors\n%s\nwant\n%s", got, c.errors)
			}
		})
	}
}

// fakeDrain is a cluster with pods on one node: Evict deletes a pod,
// after refusing it refuse[name] times as a PodDisruptionBudget would.
type fakeDrain struct {
	mu       sync.Mutex
	cordoned bool
	pods     []corev1.Pod
	refuse   map[string]int
	fail     map[string]error
	stay     map[string]bool // evicted, but never go
	replaced map[string]bool // recreated under the same name before the eviction
}

func (f *fakeDrain) Cordon(context.Context, string) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	was := f.cordoned
	f.cordoned = true
	return was, nil
}

func (f *fakeDrain) PodsOn(context.Context, string) ([]corev1.Pod, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]corev1.Pod(nil), f.pods...), nil
}

func (f *fakeDrain) Evict(_ context.Context, p *corev1.Pod, _ DrainOptions) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	if err := f.fail[p.Name]; err != nil {
		return err
	}
	if f.replaced[p.Name] {
		for i := range f.pods {
			if f.pods[i].Name == p.Name {
				f.pods[i].UID += "-new"
			}
		}
		return apierrors.NewConflict(schema.GroupResource{Resource: "pods"}, p.Name, errors.New("the UID in the precondition does not match"))
	}
	if f.refuse[p.Name] > 0 {
		f.refuse[p.Name]--
		return apierrors.NewTooManyRequests("Cannot evict pod as it would violate the pod's disruption budget.", 0)
	}
	if f.stay[p.Name] {
		return nil
	}
	for i := range f.pods {
		if f.pods[i].Name == p.Name {
			f.pods = append(f.pods[:i], f.pods[i+1:]...)
			break
		}
	}
	return nil
}

func (f *fakeDrain) PodGone(_ context.Context, p *corev1.Pod) (bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, x := range f.pods {
		if x.Name == p.Name && x.UID == p.UID {
			return false, nil
		}
	}
	return true, nil
}

func fastDrain(t *testing.T) {
	retry, poll := DrainRetry, DrainPoll
	DrainRetry, DrainPoll = time.Millisecond, time.Millisecond
	t.Cleanup(func() { DrainRetry, DrainPoll = retry, poll })
}

func TestRunDrain(t *testing.T) {
	fastDrain(t)
	f := &fakeDrain{pods: []corev1.Pod{drainPod("web", "ReplicaSet", nil), drainPod("agent", "DaemonSet", nil)}, refuse: map[string]int{"web": 2}}
	var out strings.Builder
	if err := RunDrain(context.Background(), f, "n1", DrainOptions{IgnoreDaemonSets: true}, &out); err != nil {
		t.Fatal(err)
	}
	want := "node/n1 cordoned\n" +
		"Warning: ignoring DaemonSet-managed Pods: ns/agent\n" +
		"evicting pod ns/web\n" +
		`error when evicting pods/"web" -n "ns" (will retry after 1ms): Cannot evict pod as it would violate the pod's disruption budget.` + "\n" +
		"evicting pod ns/web\n" +
		`error when evicting pods/"web" -n "ns" (will retry after 1ms): Cannot evict pod as it would violate the pod's disruption budget.` + "\n" +
		"evicting pod ns/web\n" +
		"pod/web evicted\n" +
		"node/n1 drained\n"
	if out.String() != want {
		t.Errorf("output:\n%s\nwant:\n%s", out.String(), want)
	}
	if !f.cordoned || len(f.pods) != 1 {
		t.Errorf("cordoned %v, pods left %v", f.cordoned, f.pods)
	}

	// again: already cordoned, nothing left to evict; deleting says so
	out.Reset()
	if err := RunDrain(context.Background(), f, "n1", DrainOptions{IgnoreDaemonSets: true, DisableEviction: true}, &out); err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(out.String(), "node/n1 already cordoned\n") || !strings.HasSuffix(out.String(), "node/n1 drained\n") {
		t.Errorf("output:\n%s", out.String())
	}
}

// A pod replaced under the same name (a StatefulSet's) fails the UID
// precondition: the listed one is gone, the drain goes on.
func TestRunDrainReplacedPod(t *testing.T) {
	fastDrain(t)
	f := &fakeDrain{pods: []corev1.Pod{drainPod("web-0", "StatefulSet", nil)}, replaced: map[string]bool{"web-0": true}}
	var out strings.Builder
	if err := RunDrain(context.Background(), f, "n1", DrainOptions{Timeout: 5}, &out); err != nil {
		t.Fatalf("err = %v\n%s", err, out.String())
	}
}

func TestRunDrainFailures(t *testing.T) {
	fastDrain(t)
	f := &fakeDrain{pods: []corev1.Pod{drainPod("web", "ReplicaSet", nil), drainPod("db", "StatefulSet", nil)}, fail: map[string]error{"db": errors.New("forbidden")}}
	var out strings.Builder
	err := RunDrain(context.Background(), f, "n1", DrainOptions{}, &out)
	if err == nil || err.Error() != `unable to drain node "n1": evicting pod ns/db: forbidden` {
		t.Errorf("err = %v", err)
	}
	// the others went
	if len(f.pods) != 1 || f.pods[0].Name != "db" {
		t.Errorf("pods left: %v", f.pods)
	}

	// a pod that never goes: the timeout ends the wait
	f = &fakeDrain{pods: []corev1.Pod{drainPod("web", "ReplicaSet", nil)}, stay: map[string]bool{"web": true}}
	start := time.Now()
	err = RunDrain(context.Background(), f, "n1", DrainOptions{Timeout: 1}, &out)
	if err == nil || err.Error() != `unable to drain node "n1": not done within 1s` || time.Since(start) > 3*time.Second {
		t.Errorf("err = %v after %v", err, time.Since(start))
	}
}
