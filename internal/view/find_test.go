package view

import (
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func findPod(uid, name, image string, annotations map[string]any) source.Item {
	md := map[string]any{"name": name, "namespace": "ns", "uid": uid, "labels": map[string]any{"tier": "x"}}
	if annotations != nil {
		md["annotations"] = annotations
	}
	return item(map[string]any{
		"apiVersion": "v1", "kind": "Pod",
		"metadata": md,
		"spec": map[string]any{"containers": []any{
			map[string]any{"name": "web", "image": image},
			map[string]any{"name": "sidecar", "image": "envoy:1.30", "env": []any{map[string]any{"name": "UPSTREAM", "value": "localhost"}}},
		}},
	})
}

func findView(t *testing.T, stages ...pipeline.Stage) *View {
	t.Helper()
	v, err := New(pipeline.Pipeline{
		Source: pipeline.Source{Resource: "pods"},
		Stages: stages,
		Render: pipeline.Render{Columns: []pipeline.Column{{Name: "NAME", Path: "metadata.name"}}},
	}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{
		findPod("a", "web-0", "nginx:1.25", nil),
		findPod("b", "web-1", "nginx:1.27", map[string]any{"kubectl.kubernetes.io/last-applied-configuration": `{"image":"redis"}`}),
		findPod("c", "cache-0", "redis:7", nil),
	}}, t0)
	return v
}

func matchCells(t *testing.T, v *View) map[string]string {
	t.Helper()
	f, _ := v.Frame(t0.Add(time.Second))
	col := -1
	for i, c := range v.cols {
		if c.find {
			col = i
		}
	}
	out := map[string]string{}
	for _, r := range f.Rows {
		if col >= 0 {
			out[r.Cells[0]] = r.Cells[col]
		}
	}
	return out
}

func TestFindMatchesObject(t *testing.T) {
	v := findView(t, pipeline.Stage{Find: "nginx"})
	if got := names(v); !slices.Equal(got, []string{"web-0", "web-1"}) {
		t.Fatalf("rows = %v", got)
	}
	if got := matchCells(t, v)["web-0"]; got != "1× spec.containers[name=web].image: nginx:1.25" {
		t.Fatalf("MATCH = %q", got)
	}
	// keys match too; the hits are counted, all listed in the tooltip
	if err := v.SetStages([]pipeline.Stage{{Find: "name"}}); err != nil {
		t.Fatal(err)
	}
	if got := names(v); len(got) != 3 {
		t.Fatalf("rows = %v", got)
	}
	cell := matchCells(t, v)["web-0"]
	if !strings.HasSuffix(cell, "× metadata.name: web-0") || strings.HasPrefix(cell, "1×") {
		t.Fatalf("MATCH = %q", cell)
	}
	if e := v.entries["a"]; !strings.Contains(e.findTip, "spec.containers[name=sidecar].env[name=UPSTREAM].name: UPSTREAM") {
		t.Fatalf("tip = %q", e.findTip)
	}
}

func TestFindSkipsNoise(t *testing.T) {
	// the last-applied annotation says redis, only cache-0 really has it
	v := findView(t, pipeline.Stage{Find: "redis"})
	if got := names(v); !slices.Equal(got, []string{"cache-0"}) {
		t.Fatalf("rows = %v", got)
	}
}

func TestFindSyntax(t *testing.T) {
	for _, tc := range []struct {
		find string
		want []string
	}{
		{"nginx !1.27", []string{"web-0"}},
		{"^nginx", []string{"web-0", "web-1"}},
		{"^web$", []string{"cache-0", "web-0", "web-1"}}, // the container name
		{"^web-0$", []string{"web-0"}},
		{"1.25 | redis", []string{"cache-0", "web-0"}},
		{"upstream localhost", []string{"cache-0", "web-0", "web-1"}},
	} {
		v := findView(t, pipeline.Stage{Find: tc.find})
		got := names(v)
		slices.Sort(got)
		if !slices.Equal(got, tc.want) {
			t.Errorf("find %q = %v, want %v", tc.find, got, tc.want)
		}
	}
}

func TestFindColumnComesAndGoes(t *testing.T) {
	v := findView(t, pipeline.Stage{Grep: "web"})
	if len(v.cols) != 1 {
		t.Fatalf("cols = %d", len(v.cols))
	}
	// the grep still matches the row only, not the MATCH cell
	if err := v.SetStages([]pipeline.Stage{{Grep: "image"}, {Find: "nginx"}}); err != nil {
		t.Fatal(err)
	}
	if got := names(v); len(got) != 0 {
		t.Fatalf("grep matched the MATCH column: %v", got)
	}
	if err := v.SetStages([]pipeline.Stage{{Grep: "web"}, {Find: "nginx"}}); err != nil {
		t.Fatal(err)
	}
	if len(v.cols) != 2 || v.cols[1].info.Name != FindColumn || !v.cols[1].info.Find {
		t.Fatalf("cols = %+v", v.cols)
	}
	f, _ := v.Frame(t0.Add(time.Second))
	if len(f.Columns) != 2 {
		t.Fatalf("frame columns = %+v", f.Columns)
	}
	// sortable by it
	if err := v.SetStages([]pipeline.Stage{{Find: "nginx"}, {Sort: []string{"-MATCH"}}}); err != nil {
		t.Fatal(err)
	}
	if got := names(v); !slices.Equal(got, []string{"web-1", "web-0"}) {
		t.Fatalf("sorted = %v", got)
	}
	if err := v.SetStages(nil); err != nil {
		t.Fatal(err)
	}
	if len(v.cols) != 1 || len(names(v)) != 3 {
		t.Fatalf("cols = %d, rows = %v", len(v.cols), names(v))
	}
	// a new render keeps it last
	if err := v.SetStages([]pipeline.Stage{{Find: "nginx"}}); err != nil {
		t.Fatal(err)
	}
	if err := v.SetRender(pipeline.Render{Columns: []pipeline.Column{{Name: "NAME", Path: "metadata.name"}, {Name: "NS", Path: "metadata.namespace"}}}); err != nil {
		t.Fatal(err)
	}
	if len(v.cols) != 3 || !v.cols[1].find {
		t.Fatalf("cols after SetRender = %+v", v.cols)
	}
	if got := matchCells(t, v)["web-1"]; got != "1× spec.containers[name=web].image: nginx:1.27" {
		t.Fatalf("MATCH = %q", got)
	}
}

func TestFindFollowsUpdates(t *testing.T) {
	v := findView(t, pipeline.Stage{Find: "nginx"})
	v.Apply(source.Event{Type: source.Modified, Item: findPod("c", "cache-0", "nginx:1.28", nil)}, t0.Add(time.Second))
	if got := names(v); len(got) != 3 {
		t.Fatalf("rows = %v", got)
	}
	if got := matchCells(t, v)["cache-0"]; got != "1× spec.containers[name=web].image: nginx:1.28" {
		t.Fatalf("MATCH = %q", got)
	}
}

func TestFindSecretData(t *testing.T) {
	leaves := findLeaves(map[string]any{"kind": "Secret", "data": map[string]any{"password": "aHVudGVyMg=="}})
	cells := findCells(leaves)
	if !pipeline.MatchGrep(pipeline.ParseGrep("aHVudGVy"), cells) {
		t.Fatal("base64 value not found")
	}
	if pipeline.MatchGrep(pipeline.ParseGrep("hunter2"), cells) {
		t.Fatal("matched the decoded value")
	}
}

func TestHitText(t *testing.T) {
	terms := pipeline.ParseGrep("needle")
	long := strings.Repeat("a", 200) + "needle" + strings.Repeat("b", 200)
	leaves := findLeaves(map[string]any{"data": map[string]any{"script": "line one\nwith needle here\nline three", "long": long}})
	cell, tip := findResult(leaves, terms)
	if !strings.HasPrefix(cell, "2× data.long: …") || !strings.Contains(cell, "needle") || !strings.HasSuffix(cell, "…") {
		t.Fatalf("cell = %q", cell)
	}
	if !strings.Contains(tip, "data.script: … with needle here …") {
		t.Fatalf("tip = %q", tip)
	}
}

func TestFindColumnPlace(t *testing.T) {
	cols := []pipeline.Column{{Name: "NAMESPACE", Path: "metadata.namespace"}, {Name: "NAME", Path: "metadata.name"}, {Name: "IMAGE", Path: "spec.containers[0].image"}}
	at := func(v *View) []string {
		var out []string
		for _, c := range v.cols {
			out = append(out, c.info.Name)
		}
		return out
	}
	open := func(after *string) *View {
		v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "pods"}, Stages: []pipeline.Stage{{Find: "nginx"}}, Render: pipeline.Render{Columns: cols}}, Options{FindAfter: after})
		if err != nil {
			t.Fatal(err)
		}
		v.Apply(source.Event{Type: source.Relist, Items: []source.Item{findPod("a", "web-0", "nginx:1.25", nil)}}, t0)
		return v
	}
	str := func(s string) *string { return &s }
	// right after NAME by default, and when the column it followed isn't shown
	for _, after := range []*string{nil, str("GONE")} {
		if got := at(open(after)); !slices.Equal(got, []string{"NAMESPACE", "NAME", "MATCH", "IMAGE"}) {
			t.Fatalf("after %v: %v", after, got)
		}
	}
	if got := at(open(str(""))); !slices.Equal(got, []string{"MATCH", "NAMESPACE", "NAME", "IMAGE"}) {
		t.Fatalf("first: %v", got)
	}
	v := open(str("image"))
	if got := at(v); !slices.Equal(got, []string{"NAMESPACE", "NAME", "IMAGE", "MATCH"}) {
		t.Fatalf("after IMAGE: %v", got)
	}
	// moved: the cells follow, grep still skips it
	v.SetFindAfter(str("NAMESPACE"))
	if got := at(v); !slices.Equal(got, []string{"NAMESPACE", "MATCH", "NAME", "IMAGE"}) {
		t.Fatalf("moved: %v", got)
	}
	if c := v.entries["a"].cells; c[1] != "1× spec.containers[name=web].image: nginx:1.25" || c[2] != "web-0" {
		t.Fatalf("cells = %v", c)
	}
	if err := v.SetStages([]pipeline.Stage{{Find: "nginx"}, {Grep: "containers"}}); err != nil {
		t.Fatal(err)
	}
	if len(names(v)) != 0 {
		t.Fatal("grep matched the MATCH cell")
	}
	if err := v.SetStages([]pipeline.Stage{{Find: "nginx"}, {Grep: "^nginx:1.25$"}}); err != nil {
		t.Fatal(err)
	}
	if len(names(v)) != 1 {
		t.Fatal("grep missed the IMAGE cell after MATCH")
	}
}

func TestFindSortsByCount(t *testing.T) {
	v := findView(t, pipeline.Stage{Find: "web | nginx"}, pipeline.Stage{Sort: []string{"-MATCH"}})
	got := names(v)
	// web-0 / web-1: 3 hits (their name, the web container's name, its image); cache-0: 1 (the container's name)
	if got[len(got)-1] != "cache-0" {
		t.Fatalf("sorted = %v", got)
	}
}

func TestFindColumnIsNoChoice(t *testing.T) {
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "pods"}, Stages: []pipeline.Stage{{Find: "nginx"}}}, Options{})
	if err != nil {
		t.Fatal(err)
	}
	v.Apply(source.Event{Type: source.Relist, Items: []source.Item{findPod("a", "web-0", "nginx:1.25", nil)}}, t0)
	if len(v.cols) < 2 || !v.cols[1].find {
		t.Fatalf("cols = %+v", v.cols)
	}
	for _, o := range v.ColumnChoices().Options {
		if o.Name == FindColumn {
			t.Fatalf("MATCH among the column choices: %+v", o)
		}
	}
}
