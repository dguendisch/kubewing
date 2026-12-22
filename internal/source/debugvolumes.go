package source

import (
	"fmt"
	"path"
	"slices"
	"strings"

	corev1 "k8s.io/api/core/v1"
)

// VolumesRoot is where "organized" mounts every pod volume, and where
// "mirrored" mounts a volume the target only mounts with a subPath.
const VolumesRoot = "/volumes"

// DebugMounts are the volume mounts of a debug container (see
// config.DebugVolumes): "mirrored" copies the target container's mounts,
// "organized" mounts each pod volume under /volumes/<name>, "none" (or "")
// none. Ephemeral containers can't have subPath mounts, so a mirrored one
// mounts its whole volume under /volumes instead. Bidirectional propagation
// (only for privileged containers) becomes HostToContainer. The lines say
// what's mounted where, for the session's output. Pure.
func DebugMounts(pod *corev1.Pod, target, mode string) ([]corev1.VolumeMount, []string, error) {
	var ms []corev1.VolumeMount
	var lines []string
	used := func(p string) bool {
		return slices.ContainsFunc(ms, func(m corev1.VolumeMount) bool { return m.MountPath == p })
	}
	switch mode {
	case "", "none":
		return nil, nil, nil
	case "organized":
		for _, v := range pod.Spec.Volumes {
			ms = append(ms, corev1.VolumeMount{Name: v.Name, MountPath: path.Join(VolumesRoot, v.Name)})
		}
		if len(ms) == 0 {
			return nil, []string{"the pod has no volumes"}, nil
		}
	case "mirrored":
		if target == "" {
			return nil, nil, fmt.Errorf("volumes mirrored needs a target container (organized or none without one)")
		}
		c := podContainer(pod, target)
		if c == nil {
			return nil, nil, fmt.Errorf("pod %s has no container %q to mirror the volumes of", pod.Name, target)
		}
		var whole []string
		for _, m := range c.VolumeMounts {
			if m.SubPath != "" || m.SubPathExpr != "" {
				if p := path.Join(VolumesRoot, m.Name); !slices.Contains(whole, m.Name) && !used(p) {
					whole = append(whole, m.Name)
					ms = append(ms, corev1.VolumeMount{Name: m.Name, MountPath: p, ReadOnly: m.ReadOnly})
				}
				continue
			}
			if used(m.MountPath) {
				continue
			}
			if m.MountPropagation != nil && *m.MountPropagation == corev1.MountPropagationBidirectional {
				m.MountPropagation = ptr(corev1.MountPropagationHostToContainer)
			}
			ms = append(ms, m)
		}
		if len(ms) == 0 {
			return nil, []string{target + " mounts no volumes"}, nil
		}
		for _, n := range whole {
			lines = append(lines, fmt.Sprintf("%s is a subPath mount in %s: mounted whole at %s", n, target, path.Join(VolumesRoot, n)))
		}
	default:
		return nil, nil, fmt.Errorf("unknown volumes %q (known: mirrored, organized, none)", mode)
	}
	list := make([]string, len(ms))
	for i, m := range ms {
		list[i] = m.Name + " → " + m.MountPath
		if m.ReadOnly {
			list[i] += " (ro)"
		}
	}
	return ms, append([]string{"mounting " + strings.Join(list, ", ")}, lines...), nil
}

// podContainer is the pod's container, init or sidecar container of that name.
func podContainer(pod *corev1.Pod, name string) *corev1.Container {
	for _, cs := range [][]corev1.Container{pod.Spec.Containers, pod.Spec.InitContainers} {
		for i := range cs {
			if cs[i].Name == name {
				return &cs[i]
			}
		}
	}
	return nil
}
