package nodeexporter

import (
	"fmt"
	"reflect"
	"strings"
	"testing"
)

func TestCatalogMergesScalarMetadata(t *testing.T) {
	var c Catalog
	for _, body := range []string{`# HELP node_fs_bytes Filesystem space.
# TYPE node_fs_bytes gauge
node_fs_bytes{mountpoint="/",device="sda"} 42
node_fs_bytes{mountpoint="/tmp",device="tmpfs"} 10
# TYPE node_cpu_seconds_total counter
node_cpu_seconds_total{cpu="0",mode="idle"} 123
# TYPE request_seconds histogram
request_seconds_bucket{le="+Inf"} 1
request_seconds_sum 1
request_seconds_count 1
node_scrape_collector_success{collector="filesystem"} 1
`, `# TYPE node_fs_bytes gauge
node_fs_bytes{mountpoint="/",device="sdb"} 24
node_scrape_collector_success{collector="cpu"} 1
node_scrape_collector_success{collector="filesystem"} 1
`} {
		if err := c.Add(strings.NewReader(body)); err != nil {
			t.Fatal(err)
		}
	}
	if c.Sampled != 2 || len(c.Metrics) != 3 || c.Truncated {
		t.Fatalf("catalog = %+v", c)
	}
	m := c.Metrics[1]
	if m.Name != "node_fs_bytes" || m.Help != "Filesystem space." || m.Type != "gauge" || !reflect.DeepEqual(m.Labels, map[string][]string{"device": {"sda", "sdb", "tmpfs"}, "mountpoint": {"/", "/tmp"}}) {
		t.Fatalf("metric = %+v", m)
	}
	if c.Metrics[0].Type != "counter" || !reflect.DeepEqual(c.Collectors, []string{"cpu", "filesystem"}) {
		t.Fatalf("catalog = %+v", c)
	}
	before := fmt.Sprint(c)
	if err := c.Add(strings.NewReader("broken{\n")); err == nil || fmt.Sprint(c) != before {
		t.Fatalf("bad scrape changed catalog: %v", err)
	}
}

func TestCatalogBounds(t *testing.T) {
	var b strings.Builder
	fmt.Fprintf(&b, "# HELP many %s\n", strings.Repeat("x", 1100))
	for i := range 70 {
		fmt.Fprintf(&b, "many{value=%q} 1\n", fmt.Sprint(i))
	}
	for i := range 4100 {
		fmt.Fprintf(&b, "metric_%04d 1\n", i)
	}
	var c Catalog
	if err := c.Add(strings.NewReader(b.String())); err != nil {
		t.Fatal(err)
	}
	if !c.Truncated || len(c.Metrics) != 4096 || len(c.Metrics[0].Help) != 1024 || len(c.Metrics[0].Labels["value"]) != 64 {
		t.Fatalf("bounds: %d metrics, first %+v, truncated=%v", len(c.Metrics), c.Metrics[0], c.Truncated)
	}
}
