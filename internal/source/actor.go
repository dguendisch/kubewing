package source

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	k8stypes "k8s.io/apimachinery/pkg/types"
)

// Actor performs object actions. Callers go through the safety model
// (internal/safety) first; implementations do no policy checks themselves.
type Actor interface {
	// ContextName resolves a pane's cluster ("" = current) to the context
	// name the safety policy matches against.
	ContextName(cluster string) (string, error)
	// Describe renders `kubectl describe` output (including events).
	Describe(ctx context.Context, cluster string, res Resolved, namespace, name string) (string, error)
	// Delete deletes one object, as kubectl delete does with o. uid is a
	// precondition: an object recreated under the same name in the meantime
	// is never deleted. A missing one is a NotFound error (apierrors.IsNotFound).
	Delete(ctx context.Context, cluster string, res Resolved, namespace, name string, uid k8stypes.UID, o DeleteOptions) error
	// Get reads one object fresh from the API server, without managedFields.
	// A missing one is a NotFound error (apierrors.IsNotFound).
	Get(ctx context.Context, cluster string, res Resolved, namespace, name string) (*unstructured.Unstructured, error)
	// GetManaged is Get with metadata.managedFields kept (the blame).
	GetManaged(ctx context.Context, cluster string, res Resolved, namespace, name string) (*unstructured.Unstructured, error)
	// Patch sends a JSON merge patch and returns the object as stored; with
	// dryRun the server only reports what it would store.
	Patch(ctx context.Context, cluster string, res Resolved, namespace, name string, patch []byte, dryRun bool) (*unstructured.Unstructured, error)
	// Apply sends an object (JSON) as a server-side apply with field
	// manager kubewing, as kubectl apply --server-side does, and returns it
	// as stored; dryRun only reports what would be stored. Without force,
	// a change of a field another manager owns is a conflict; with force it
	// takes the field over. API errors keep their reason
	// (apierrors.IsConflict tells a conflict).
	Apply(ctx context.Context, cluster string, res Resolved, namespace, name string, obj []byte, dryRun, force bool) (*unstructured.Unstructured, error)
	// Scale sets an object's replicas through its scale subresource (as
	// kubectl scale does); NotFound if the resource has none.
	Scale(ctx context.Context, cluster string, res Resolved, namespace, name string, replicas int64) error
	// Exec runs cmd in a pod container with a TTY until it exits or ctx ends.
	Exec(ctx context.Context, cluster, namespace, pod, container string, cmd []string, s ExecStreams) error
	// Debug adds an ephemeral container to a pod, like `kubectl debug -it`,
	// waits until it runs and attaches to it with a TTY until it exits or ctx
	// ends. The container stays in the pod spec (terminated) afterwards.
	Debug(ctx context.Context, cluster, namespace, pod string, d DebugSpec, s ExecStreams) error
	// OpsPod creates a privileged pod on a node (ops-toolbelt's ops-pod),
	// waits until it runs, opens a shell in it with a TTY until it exits or
	// ctx ends, then deletes the pod.
	OpsPod(ctx context.Context, cluster string, p OpsPodSpec, s ExecStreams) error
	// Drain cordons a node and evicts its pods, as kubectl drain does,
	// writing its progress to out (a line each) until every pod is gone,
	// a pod can't go (o says which may) or ctx ends.
	Drain(ctx context.Context, cluster, node string, o DrainOptions, out io.Writer) error
	// Shell runs a local shell (the user's login shell, in a PTY) with
	// $KUBECONFIG set to a kubeconfig of its own whose current context is
	// the cluster's, in namespace ("" = the context's), and env ("K=V")
	// added, until it exits or ctx ends.
	Shell(ctx context.Context, cluster, namespace string, env []string, s ExecStreams) error
	// PortForward forwards local ports on 127.0.0.1 to a pod ("8080:80",
	// ":80" for a random local port) until Stop.
	PortForward(ctx context.Context, cluster, namespace, pod string, ports []string) (*Forward, error)
	// Logs streams a pod container's logs to w (one write per log line,
	// trailing newline kept) with RFC 3339 timestamps, following until the
	// stream ends (container gone) or ctx ends.
	Logs(ctx context.Context, cluster, namespace, pod, container string, o LogOptions, w io.Writer) error
}

// DeleteOptions are kubectl delete's: Cascade is --cascade (background,
// foreground or orphan; "" = background, kubectl's default), Force is
// --force: no graceful deletion (grace period 0), the object goes at once
// without waiting for what it runs to stop.
type DeleteOptions struct {
	Cascade string `json:"cascade,omitempty"`
	Force   bool   `json:"force,omitempty"`
}

// Propagation is Cascade as the API's propagation policy.
func (o DeleteOptions) Propagation() (metav1.DeletionPropagation, error) {
	switch o.Cascade {
	case "", "background":
		return metav1.DeletePropagationBackground, nil
	case "foreground":
		return metav1.DeletePropagationForeground, nil
	case "orphan":
		return metav1.DeletePropagationOrphan, nil
	}
	return "", fmt.Errorf("unknown cascade %q: background, foreground or orphan", o.Cascade)
}

// LogOptions bounds a log stream. TailLines starts that many lines back
// ("" = from the start); SinceTime starts just after a timestamp (to resume
// after a restart or a dropped stream); SinceSeconds starts that long ago.
// All unset = the whole log. NoFollow reads what is there and returns
// (kubectl logs without -f). Previous reads the container's previous,
// terminated instance (kubectl logs -p).
type LogOptions struct {
	TailLines    *int64
	SinceTime    *time.Time
	SinceSeconds *int64
	NoFollow     bool
	Previous     bool
}

// ExecStreams are the TTY streams of an exec session.
type ExecStreams struct {
	Stdin  io.Reader
	Stdout io.Writer
	// Resize delivers terminal size changes; closed when the session ends.
	Resize <-chan TerminalSize
}

// DebugSpec describes a debug container.
type DebugSpec struct {
	// Name of the new ephemeral container (unique in the pod).
	Name  string
	Image string
	// Target shares that container's process namespace ("" = none).
	Target string
	// Profile is a kubectl debug --profile value (general, netadmin …).
	Profile string
	// VolumeMounts mount the pod's volumes (see DebugMounts).
	VolumeMounts []corev1.VolumeMount
	// Started is called once the container runs, before attaching.
	Started func()
	// Progress reports what happens until then, one line each: the
	// container's waiting reason and the kubelet's events for it (Pulling
	// image …, Pulled …), as kubectl debug shows them.
	Progress func(line string)
}

// TerminalSize is a terminal's size in cells.
type TerminalSize struct{ Cols, Rows uint16 }

// Port is one forwarded port.
type Port struct {
	Local  uint16 `json:"local"`
	Remote uint16 `json:"remote"`
}

// Forward is a running port-forward.
type Forward struct {
	Ports []Port
	// Done is closed when the forward ends (Stop, pod gone, connection lost);
	// Err then tells why (nil after Stop).
	Done <-chan struct{}
	Err  func() error
	Stop func()
}

// ContextName implements Actor.
func (o *ClusterOpener) ContextName(cluster string) (string, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return "", err
	}
	return c.Context, nil
}

// Delete implements Actor.
func (o *ClusterOpener) Delete(ctx context.Context, cluster string, res Resolved, namespace, name string, uid k8stypes.UID, do DeleteOptions) error {
	c, err := o.cluster(cluster)
	if err != nil {
		return err
	}
	return c.Delete(ctx, res, namespace, name, uid, do)
}

// Delete deletes one object with a UID precondition, o's propagation
// (background by default, as kubectl's) and, forced, a grace period of 0.
func (c *Cluster) Delete(ctx context.Context, res Resolved, namespace, name string, uid k8stypes.UID, o DeleteOptions) error {
	prop, err := o.Propagation()
	if err != nil {
		return err
	}
	rc, err := c.restClient(res.GVR.GroupVersion())
	if err != nil {
		return err
	}
	opts := metav1.DeleteOptions{
		TypeMeta:          metav1.TypeMeta{Kind: "DeleteOptions", APIVersion: "v1"},
		PropagationPolicy: &prop,
	}
	if o.Force {
		opts.GracePeriodSeconds = ptr[int64](0)
	}
	if uid != "" {
		opts.Preconditions = &metav1.Preconditions{UID: &uid}
	}
	body, err := json.Marshal(opts)
	if err != nil {
		return err
	}
	req := rc.Delete().Resource(res.GVR.Resource).Name(name).Body(body).SetHeader("Content-Type", "application/json")
	if res.Namespaced {
		req = req.Namespace(namespace)
	}
	if b, err := req.DoRaw(ctx); err != nil {
		return fmt.Errorf("delete %s/%s: %w", res.GVR.Resource, name, apiError{statusError(b, err).Error(), err})
	}
	return nil
}

// statusError prefers the API server's Status message: the raw serializer
// can't decode Status, so client-go's own error only names the HTTP reason.
func statusError(body []byte, err error) error {
	var st metav1.Status
	if json.Unmarshal(body, &st) == nil && st.Kind == "Status" && st.Message != "" {
		return errors.New(st.Message)
	}
	return err
}
