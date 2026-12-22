package source

import (
	"fmt"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/yaml"
)

// The profiles as kubectl debug applies them to an ephemeral container.
func TestDebugSecurityContext(t *testing.T) {
	for profile, want := range map[string]string{
		"":           "capabilities:\n  add:\n  - SYS_PTRACE\n",
		"general":    "capabilities:\n  add:\n  - SYS_PTRACE\n",
		"baseline":   "null\n",
		"restricted": "allowPrivilegeEscalation: false\ncapabilities:\n  drop:\n  - ALL\nrunAsNonRoot: true\nseccompProfile:\n  type: RuntimeDefault\n",
		"netadmin":   "capabilities:\n  add:\n  - NET_ADMIN\n  - NET_RAW\n",
		"sysadmin":   "privileged: true\n",
	} {
		sc, err := debugSecurityContext(profile)
		if err != nil {
			t.Fatal(err)
		}
		if got, _ := yaml.Marshal(sc); string(got) != want {
			t.Errorf("%q:\n%s\nwant:\n%s", profile, got, want)
		}
	}
	if _, err := debugSecurityContext("root"); err == nil {
		t.Error("unknown profile must fail")
	}
}

func TestDebugState(t *testing.T) {
	pod := func(st corev1.ContainerState) *corev1.Pod {
		return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "p"}, Status: corev1.PodStatus{EphemeralContainerStatuses: []corev1.ContainerStatus{
			{Name: "other", State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}},
			{Name: "dbg", State: st},
		}}}
	}
	if done, err := debugState(&corev1.Pod{}, "dbg"); done || err != nil {
		t.Errorf("no status yet: %v %v", done, err)
	}
	if done, err := debugState(pod(corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ContainerCreating"}}), "dbg"); done || err != nil {
		t.Errorf("creating: %v %v", done, err)
	}
	if done, err := debugState(pod(corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}), "dbg"); !done || err != nil {
		t.Errorf("running: %v %v", done, err)
	}
	_, err := debugState(pod(corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ImagePullBackOff", Message: "pull access denied"}}), "dbg")
	if err == nil || !strings.Contains(err.Error(), "ImagePullBackOff: pull access denied") {
		t.Errorf("bad image: %v", err)
	}
	_, err = debugState(pod(corev1.ContainerState{Terminated: &corev1.ContainerStateTerminated{Reason: "Error", Message: "exec format error"}}), "dbg")
	if err == nil || !strings.Contains(err.Error(), "terminated: Error exec format error") {
		t.Errorf("terminated: %v", err)
	}
}

func TestDebugProgressLines(t *testing.T) {
	e := &corev1.Event{Reason: "Pulling", Message: `Pulling image "busybox"`, Count: 1}
	if got := eventLine(e); got != `Pulling: Pulling image "busybox"` {
		t.Errorf("event: %q", got)
	}
	e = &corev1.Event{Reason: "BackOff", Message: `Back-off pulling image "nope"`, Count: 3}
	if got := eventLine(e); got != `BackOff: Back-off pulling image "nope" (x3)` {
		t.Errorf("repeated event: %q", got)
	}
	p := &corev1.Pod{Status: corev1.PodStatus{EphemeralContainerStatuses: []corev1.ContainerStatus{
		{Name: "dbg", State: corev1.ContainerState{Waiting: &corev1.ContainerStateWaiting{Reason: "ContainerCreating"}}},
	}}}
	if got := waitingLine(p, "dbg"); got != "waiting: ContainerCreating" {
		t.Errorf("waiting: %q", got)
	}
	if got := waitingLine(p, "other"); got != "" {
		t.Errorf("unknown container: %q", got)
	}
}

// A regular container (the ops pod's) is found as well as an ephemeral one;
// a pod the kubelet rejected fails instead of waiting for the timeout.
func TestDebugStateRegularContainerAndFailedPod(t *testing.T) {
	p := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "ops"}, Status: corev1.PodStatus{ContainerStatuses: []corev1.ContainerStatus{
		{Name: OpsPodContainer, State: corev1.ContainerState{Running: &corev1.ContainerStateRunning{}}},
	}}}
	if done, err := debugState(p, OpsPodContainer); !done || err != nil {
		t.Errorf("running: %v %v", done, err)
	}
	p = &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "ops"}, Status: corev1.PodStatus{Phase: corev1.PodFailed, Reason: "OutOfpods", Message: "Node didn't have enough resource: pods"}}
	if _, err := debugState(p, OpsPodContainer); err == nil || !strings.Contains(err.Error(), "pod ops failed: OutOfpods") {
		t.Errorf("rejected: %v", err)
	}
}

// Which of the pod's volumes a debug container mounts, and what it says about them.
func TestDebugMounts(t *testing.T) {
	bidi, h2c := corev1.MountPropagationBidirectional, corev1.MountPropagationHostToContainer
	pod := &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "web"}, Spec: corev1.PodSpec{
		Volumes:        []corev1.Volume{{Name: "data"}, {Name: "conf"}, {Name: "cache"}, {Name: "host"}},
		InitContainers: []corev1.Container{{Name: "proxy", VolumeMounts: []corev1.VolumeMount{{Name: "cache", MountPath: "/cache"}}}},
		Containers: []corev1.Container{
			{Name: "app", VolumeMounts: []corev1.VolumeMount{
				{Name: "data", MountPath: "/data"},
				{Name: "conf", MountPath: "/etc/app/app.yaml", SubPath: "app.yaml", ReadOnly: true},
				{Name: "conf", MountPath: "/etc/app/log.yaml", SubPath: "log.yaml", ReadOnly: true},
				{Name: "host", MountPath: "/host", MountPropagation: &bidi},
			}},
			{Name: "bare"},
		},
	}}
	mounts := func(ms []corev1.VolumeMount) string {
		var out []string
		for _, m := range ms {
			s := m.Name + ":" + m.MountPath
			if m.ReadOnly {
				s += ":ro"
			}
			if m.SubPath != "" {
				s += ":subPath"
			}
			if m.MountPropagation != nil {
				s += ":" + string(*m.MountPropagation)
			}
			out = append(out, s)
		}
		return strings.Join(out, " ")
	}
	for _, c := range []struct {
		target, mode, mounts, lines, err string
	}{
		{"app", "", "", "", ""},
		{"app", "none", "", "", ""},
		// subPath mounts can't be copied: their volume whole, once; Bidirectional needs privileges
		{"app", "mirrored", "data:/data conf:/volumes/conf:ro host:/host:" + string(h2c),
			"mounting data → /data, conf → /volumes/conf (ro), host → /host | conf is a subPath mount in app: mounted whole at /volumes/conf", ""},
		{"proxy", "mirrored", "cache:/cache", "mounting cache → /cache", ""},
		{"bare", "mirrored", "", "bare mounts no volumes", ""},
		{"", "mirrored", "", "", "needs a target container"},
		{"nope", "mirrored", "", "", `no container "nope"`},
		// every volume, the target doesn't matter
		{"", "organized", "data:/volumes/data conf:/volumes/conf cache:/volumes/cache host:/volumes/host",
			"mounting data → /volumes/data, conf → /volumes/conf, cache → /volumes/cache, host → /volumes/host", ""},
		{"app", "all", "", "", `unknown volumes "all"`},
	} {
		ms, lines, err := DebugMounts(pod, c.target, c.mode)
		if c.err != "" {
			if err == nil || !strings.Contains(err.Error(), c.err) {
				t.Errorf("%s %s: error %v, want %q", c.target, c.mode, err, c.err)
			}
			continue
		}
		if err != nil {
			t.Errorf("%s %s: %v", c.target, c.mode, err)
		}
		if got := mounts(ms); got != c.mounts {
			t.Errorf("%s %s: mounts %q, want %q", c.target, c.mode, got, c.mounts)
		}
		if got := strings.Join(lines, " | "); got != c.lines {
			t.Errorf("%s %s: lines %q, want %q", c.target, c.mode, got, c.lines)
		}
	}
	// the copies don't change the pod's own mounts
	if p := pod.Spec.Containers[0].VolumeMounts[3].MountPropagation; *p != bidi {
		t.Errorf("pod changed: %v", *p)
	}
	if _, lines, _ := DebugMounts(&corev1.Pod{}, "", "organized"); fmt.Sprint(lines) != "[the pod has no volumes]" {
		t.Errorf("no volumes: %v", lines)
	}
}
