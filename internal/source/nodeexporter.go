package source

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/runtime/schema"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
)

// NodeMetrics is an optional source of node-exporter samples. The requested
// nodes and columns are the union needed by a cluster's open panes.
type NodeMetrics interface {
	NodeMetrics(context.Context, string, nodeexporter.Config, []string, []nodeexporter.Column) (map[string]nodeexporter.Values, error)
}

func (o *ClusterOpener) NodeMetrics(ctx context.Context, cluster string, cfg nodeexporter.Config, nodes []string, cols []nodeexporter.Column) (map[string]nodeexporter.Values, error) {
	c, err := o.cluster(cluster)
	if err != nil {
		return nil, err
	}
	return c.NodeMetrics(ctx, cfg, nodes, cols)
}

// NodeMetrics discovers exporters on each poll, so pod replacements and newly
// scheduled nodes need no persistent cache or another long-lived watch.
// Every scrape addresses one pod, never a Service that could pick another node.
func (c *Cluster) NodeMetrics(ctx context.Context, cfg nodeexporter.Config, nodes []string, cols []nodeexporter.Column) (map[string]nodeexporter.Values, error) {
	out := map[string]nodeexporter.Values{}
	if len(nodes) == 0 || len(cols) == 0 {
		return out, nil
	}
	cfg = cfg.Defaults()
	if err := cfg.Validate(); err != nil {
		return nil, err
	}
	pods, err := c.exporterPods(ctx, cfg, nodes)
	if err != nil {
		return nil, err
	}
	wanted := map[string]bool{}
	for _, node := range nodes {
		wanted[node] = true
	}
	collectors := nodeexporter.Collectors(cols)
	var mu sync.Mutex
	problems := map[string]string{}
	jobs := make(chan string)
	var wg sync.WaitGroup
	for range min(cfg.Concurrency, len(wanted)) {
		wg.Go(func() {
			for node := range jobs {
				values, err := func() (nodeexporter.Values, error) {
					pod, ok := pods[node]
					if !ok {
						return nil, fmt.Errorf("no ready exporter pod (%s in %s)", cfg.LabelSelector, cfg.Namespace)
					}
					body, err := c.exporterBody(ctx, cfg, pod.Name, collectors)
					if err != nil {
						return nil, err
					}
					return nodeexporter.Decode(bytes.NewReader(body), cols)
				}()
				mu.Lock()
				if values != nil {
					out[node] = values
				}
				if err != nil {
					problems[node] = err.Error()
				}
				mu.Unlock()
			}
		})
	}
	for node := range wanted {
		select {
		case jobs <- node:
		case <-ctx.Done():
		}
		if ctx.Err() != nil {
			break
		}
	}
	close(jobs)
	wg.Wait()
	if ctx.Err() != nil {
		return nil, ctx.Err()
	}
	if len(problems) > 0 {
		keys := make([]string, 0, len(problems))
		for node := range problems {
			keys = append(keys, node)
		}
		slices.Sort(keys)
		msg := keys[0] + ": " + problems[keys[0]]
		if len(keys) > 1 {
			msg += fmt.Sprintf(" (and %d more nodes)", len(keys)-1)
		}
		return out, fmt.Errorf("%s", msg)
	}
	return out, nil
}

func (c *Cluster) exporterPods(ctx context.Context, cfg nodeexporter.Config, nodes []string) (map[string]corev1.Pod, error) {
	rc, err := c.restClient(schema.GroupVersion{Version: "v1"})
	if err != nil {
		return nil, err
	}
	timeout, _ := time.ParseDuration(cfg.Timeout)
	wanted := map[string]bool{}
	for _, node := range nodes {
		wanted[node] = true
	}
	pods := map[string]corev1.Pod{}
	cont := ""
	for {
		lctx, cancel := context.WithTimeout(ctx, timeout)
		body, err := rc.Get().Namespace(cfg.Namespace).Resource("pods").
			Param("labelSelector", cfg.LabelSelector).Param("limit", "500").Param("continue", cont).
			SetHeader("Accept", "application/json").DoRaw(lctx)
		cancel()
		if err != nil {
			return nil, fmt.Errorf("discover pods in %s (%s): %w", cfg.Namespace, cfg.LabelSelector, statusError(body, err))
		}
		var list corev1.PodList
		if err := json.Unmarshal(body, &list); err != nil {
			return nil, fmt.Errorf("decode exporter pods: %w", err)
		}
		for _, pod := range list.Items {
			node := pod.Spec.NodeName
			if (nodes != nil && !wanted[node]) || pod.DeletionTimestamp != nil || pod.Status.Phase != corev1.PodRunning {
				continue
			}
			ready := false
			for _, condition := range pod.Status.Conditions {
				if condition.Type == corev1.PodReady && condition.Status == corev1.ConditionTrue {
					ready = true
					break
				}
			}
			if !ready {
				continue
			}
			// A rolling DaemonSet may briefly have two ready pods: choose the
			// newest deterministically; both represent this same node.
			old, exists := pods[node]
			if !exists || old.CreationTimestamp.Before(&pod.CreationTimestamp) || (old.CreationTimestamp.Equal(&pod.CreationTimestamp) && pod.Name < old.Name) {
				pods[node] = pod
			}
		}
		cont = list.Continue
		if cont == "" {
			break
		}
	}
	return pods, nil
}

func (c *Cluster) exporterBody(ctx context.Context, cfg nodeexporter.Config, pod string, collectors []string) ([]byte, error) {
	rc, err := c.restClient(schema.GroupVersion{Version: "v1"})
	if err != nil {
		return nil, err
	}
	timeout, _ := time.ParseDuration(cfg.Timeout)
	sctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req := rc.Get().Namespace(cfg.Namespace).Resource("pods").Name("http:"+pod+":"+strconv.Itoa(cfg.Port)).SubResource("proxy").Suffix(strings.TrimPrefix(cfg.Path, "/")).SetHeader("Accept", "text/plain; version=0.0.4")
	for _, collector := range collectors {
		req = req.Param("collect[]", collector)
	}
	stream, err := req.Stream(sctx)
	if err != nil {
		return nil, err
	}
	defer stream.Close()
	const limit = 8 << 20
	body, err := io.ReadAll(io.LimitReader(stream, limit+1))
	if err != nil {
		return nil, err
	}
	if len(body) > limit {
		return nil, fmt.Errorf("metrics response exceeds 8 MiB")
	}
	return body, nil
}
