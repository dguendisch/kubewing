package source

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/rest"

	"github.com/dguendisch/kubewing/internal/nodeexporter"
)

func exporterPod(name, node string) corev1.Pod {
	return corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: name}, Spec: corev1.PodSpec{NodeName: node}, Status: corev1.PodStatus{Phase: corev1.PodRunning, Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: corev1.ConditionTrue}}}}
}

func TestNodeExporterDiscoveryAndPartialFailure(t *testing.T) {
	cfg := (nodeexporter.Config{}).Defaults()
	var lists atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/api/v1/namespaces/kube-system/pods":
			if r.URL.Query().Get("labelSelector") != "component=node-exporter,origin=gardener" {
				t.Errorf("selector = %s", r.URL.RawQuery)
			}
			w.Header().Set("Content-Type", "application/json")
			lists.Add(1)
			if r.URL.Query().Get("continue") == "" {
				old, fresh, gone, pending := exporterPod("old", "n1"), exporterPod("fresh", "n1"), exporterPod("terminating", "n1"), exporterPod("pending", "n3")
				fresh.CreationTimestamp = metav1.NewTime(time.Unix(1, 0))
				gone.DeletionTimestamp = &metav1.Time{Time: time.Now()}
				pending.Status.Conditions = nil
				_ = json.NewEncoder(w).Encode(corev1.PodList{ListMeta: metav1.ListMeta{Continue: "next"}, Items: []corev1.Pod{old, fresh, gone, pending, exporterPod("unrequested", "n4")}})
			} else {
				_ = json.NewEncoder(w).Encode(corev1.PodList{Items: []corev1.Pod{exporterPod("forbidden", "n2")}})
			}
		case "/api/v1/namespaces/kube-system/pods/http:fresh:16909/proxy/metrics":
			if got := r.URL.Query()["collect[]"]; !reflect.DeepEqual(got, []string{"loadavg"}) {
				t.Errorf("collectors = %v", got)
			}
			if r.Header.Get("Accept") != "text/plain; version=0.0.4" {
				t.Errorf("Accept = %s", r.Header.Get("Accept"))
			}
			fmt.Fprint(w, "node_load1 7.97\nnode_load5 8.92\nnode_load15 9.37\n")
		case "/api/v1/namespaces/kube-system/pods/http:forbidden:16909/proxy/metrics":
			http.Error(w, "pods/proxy is forbidden", http.StatusForbidden)
		default:
			t.Errorf("unexpected request %s", r.URL)
			http.NotFound(w, r)
		}
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	values, err := c.NodeMetrics(context.Background(), cfg, []string{"n1", "n2", "n3"}, cfg.Columns)
	if err == nil || !strings.Contains(err.Error(), "n2:") || !strings.Contains(err.Error(), "1 more nodes") {
		t.Fatalf("error = %v", err)
	}
	if len(values) != 1 || !reflect.DeepEqual(values["n1"], nodeexporter.Values{"LOAD1": 7.97, "LOAD5": 8.92, "LOAD15": 9.37}) {
		t.Fatalf("values = %v", values)
	}
	if lists.Load() != 2 {
		t.Fatalf("list pages = %d", lists.Load())
	}
}

func TestNodeExporterConcurrencyAndCancellation(t *testing.T) {
	cfg := (nodeexporter.Config{Namespace: "monitoring", LabelSelector: "app=node-exporter", Port: 9100, Path: "/custom/metrics", Concurrency: 2}).Defaults()
	started := make(chan struct{}, 8)
	var active, peak atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/namespaces/monitoring/pods" {
			if r.URL.Query().Get("labelSelector") != cfg.LabelSelector {
				t.Errorf("selector: %s", r.URL)
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(corev1.PodList{Items: []corev1.Pod{exporterPod("p1", "n1"), exporterPod("p2", "n2"), exporterPod("p3", "n3")}})
			return
		}
		if !strings.HasSuffix(r.URL.Path, ":9100/proxy/custom/metrics") {
			t.Errorf("path = %s", r.URL.Path)
		}
		n := active.Add(1)
		defer active.Add(-1)
		for old := peak.Load(); n > old; old = peak.Load() {
			if peak.CompareAndSwap(old, n) {
				break
			}
		}
		started <- struct{}{}
		<-r.Context().Done()
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { _, err := c.NodeMetrics(ctx, cfg, []string{"n1", "n2", "n3"}, cfg.Columns); done <- err }()
	for range 2 {
		select {
		case <-started:
		case <-time.After(3 * time.Second):
			t.Fatal("scrapes didn't start")
		}
	}
	cancel()
	select {
	case err := <-done:
		if err != context.Canceled {
			t.Fatalf("cancel = %v", err)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("scrapes didn't cancel")
	}
	if peak.Load() != 2 {
		t.Fatalf("peak concurrency = %d", peak.Load())
	}
}

func TestNodeMetricCatalogScopeAndPartialFailure(t *testing.T) {
	var paths []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/namespaces/kube-system/pods" {
			if r.URL.Query().Get("labelSelector") != "component=node-exporter,origin=gardener" {
				t.Errorf("selector = %s", r.URL.RawQuery)
			}
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(corev1.PodList{Items: []corev1.Pod{exporterPod("p0", "outside"), exporterPod("p1", "n1"), exporterPod("p2", "n2"), exporterPod("p3", "n3"), exporterPod("p4", "n4")}})
			return
		}
		paths = append(paths, r.URL.Path)
		if r.URL.RawQuery != "" {
			t.Errorf("completion scrape was filtered: %s", r.URL)
		}
		if strings.Contains(r.URL.Path, "http:p1:") {
			http.Error(w, "forbidden", http.StatusForbidden)
			return
		}
		fmt.Fprint(w, "# HELP node_memory_bytes Memory.\n# TYPE node_memory_bytes gauge\nnode_memory_bytes 123\n")
	}))
	defer srv.Close()
	c := &Cluster{Config: &rest.Config{Host: srv.URL}, http: srv.Client()}
	got, err := c.NodeMetricCatalog(context.Background(), nodeexporter.Config{}, []string{"n4", "n3", "n2", "n1"})
	if err != nil {
		t.Fatal(err)
	}
	if got.Available != 4 || got.Sampled != 2 || len(got.Metrics) != 1 || !strings.Contains(got.Warning, "n1:") {
		t.Fatalf("catalog = %+v", got)
	}
	want := []string{
		"/api/v1/namespaces/kube-system/pods/http:p1:16909/proxy/metrics",
		"/api/v1/namespaces/kube-system/pods/http:p2:16909/proxy/metrics",
		"/api/v1/namespaces/kube-system/pods/http:p3:16909/proxy/metrics",
	}
	if !reflect.DeepEqual(paths, want) {
		t.Fatalf("scraped = %v", paths)
	}
	if _, err := c.NodeMetricCatalog(context.Background(), nodeexporter.Config{}, []string{"n1"}); err == nil {
		t.Fatal("all scrapes failed without an error")
	}
	if _, err := c.NodeMetricCatalog(context.Background(), nodeexporter.Config{}, []string{"absent"}); err == nil {
		t.Fatal("no exporters without an error")
	}
}
