package view

import (
	"slices"
	"strings"
	"testing"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/history"
	"github.com/dguendisch/kubewing/internal/pipeline"
	"github.com/dguendisch/kubewing/internal/source"
)

func operationItem(updated string) source.Item {
	return source.Item{Object: &unstructured.Unstructured{Object: map[string]any{
		"metadata": map[string]any{"name": "shoot", "uid": "shoot"},
		"status": map[string]any{
			"lastOperation": map[string]any{
				"type": "Delete", "state": "Failed", "progress": int64(0),
				"description":    "Flow failed.\n" + strings.Repeat(`DELETE https://volume.example/v3/volumes/disk: {"badRequest":{"code":400}}. `, 30),
				"lastUpdateTime": updated, "extra": false,
			},
			"lastErrors": []any{
				map[string]any{"taskID": "Terminate nodes", "description": "VM deletion failed", "lastUpdateTime": updated, "codes": []any{"ERR_INFRA_DEPENDENCIES"}},
				map[string]any{"taskID": "Delete network", "description": "Network still in use", "lastUpdateTime": updated},
			},
			"lastError": map[string]any{"description": "Worker deletion failed", "lastUpdateTime": updated},
		},
	}}, Cells: []any{"Delete Failed (0%)", "error", "errors", "unrelated"}}
}

func TestStatusTooltips(t *testing.T) {
	for _, tc := range []struct {
		name string
		cols []pipeline.Column
		defs []metav1.TableColumnDefinition
	}{
		{name: "server", defs: []metav1.TableColumnDefinition{{Name: "Last Operation"}, {Name: "Last Error"}, {Name: "Last Errors"}, {Name: "Status"}}},
		{name: "compact server names", defs: []metav1.TableColumnDefinition{{Name: "lastOperation"}, {Name: "lastError"}, {Name: "lastErrors"}, {Name: "Status"}}},
		{name: "custom fields", cols: []pipeline.Column{{Name: "OP", Path: "status.lastOperation"}, {Name: "ERR", Path: "status.lastError"}, {Name: "ERRS", Path: "status.lastErrors"}, {Name: "OTHER", Path: "status.lastErrorsOther"}}},
		{name: "custom leaves", cols: []pipeline.Column{{Name: "OP", Path: "status.lastOperation.state"}, {Name: "ERR", Path: "status.lastError.description"}, {Name: "ERRS", Path: "status.lastErrors[0].description"}, {Name: "LAST OPERATION", Expr: `"unrelated"`}}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}, Render: pipeline.Render{Columns: tc.cols}}, Options{})
			if err != nil {
				t.Fatal(err)
			}
			item := operationItem("2026-11-20T06:26:01Z")
			v.Apply(source.Event{Type: source.Relist, Columns: tc.defs, Items: []source.Item{item}}, t0)
			f, _ := v.Frame(t0)
			r, _ := row(f, "shoot")
			description := item.Object.Object["status"].(map[string]any)["lastOperation"].(map[string]any)["description"].(string)
			if want := "type: Delete\nstate: Failed\nprogress: 0\ndescription: " + description + "\nlastUpdateTime: 2026-11-20T06:26:01Z\nextra: false"; r.Tooltips[0] != want {
				t.Fatalf("operation tooltip = %q", r.Tooltips[0])
			}
			if r.Tooltips[1] != "description: Worker deletion failed\nlastUpdateTime: 2026-11-20T06:26:01Z" {
				t.Fatalf("singular error = %q", r.Tooltips[1])
			}
			if r.Tooltips[2] != "taskID: Terminate nodes\ndescription: VM deletion failed\ncodes: [\"ERR_INFRA_DEPENDENCIES\"]\nlastUpdateTime: 2026-11-20T06:26:01Z\n\ntaskID: Delete network\ndescription: Network still in use\nlastUpdateTime: 2026-11-20T06:26:01Z" || len(r.Tooltips) != 3 {
				t.Fatalf("tooltips = %+v", r.Tooltips)
			}
		})
	}
}

func TestStatusTooltipsUpdatesAndTimeTravel(t *testing.T) {
	r := &recorder{Store: history.New(history.Limits{}), on: true}
	v, err := New(pipeline.Pipeline{Source: pipeline.Source{Resource: "test"}}, Options{History: r})
	if err != nil {
		t.Fatal(err)
	}
	item := func(updated string) source.Item {
		i := operationItem(updated)
		delete(i.Object.Object["status"].(map[string]any), "lastError") // singular server heading, plural status
		return i
	}
	v.Apply(source.Event{Type: source.Relist, Columns: []metav1.TableColumnDefinition{{Name: "Last Operation"}, {Name: "Last Error"}}, Items: []source.Item{r.item(item("old"), t0)}}, t0)
	f, _ := v.Frame(t0)
	before, _ := row(f, "shoot")
	if !strings.Contains(before.Tooltips[1], "Network still in use") {
		t.Fatalf("plural errors missing: %+v", before)
	}
	if _, changed := v.Frame(t0); changed {
		t.Fatal("unchanged details sent again")
	}
	v.Apply(source.Event{Type: source.Modified, Item: r.item(item("new"), t0.Add(time.Second))}, t0.Add(time.Second))
	f, changed := v.Frame(t0.Add(time.Second))
	after, _ := row(f, "shoot")
	if !changed || !slices.Equal(before.Cells, after.Cells) || !strings.Contains(after.Tooltips[0], "lastUpdateTime: new") || !strings.Contains(after.Tooltips[1], "lastUpdateTime: new") {
		t.Fatalf("detail-only update: %+v", f)
	}
	if err := v.SetTime(t0); err != nil {
		t.Fatal(err)
	}
	past, _ := row(frameAt(t, v), "shoot")
	if past.Tooltips[0] != before.Tooltips[0] || past.Tooltips[1] != before.Tooltips[1] {
		t.Fatalf("past details: %+v", past)
	}
	if err := v.SetTime(time.Time{}); err != nil {
		t.Fatal(err)
	}
	live, _ := row(frameAt(t, v), "shoot")
	if live.Tooltips[0] != after.Tooltips[0] || live.Tooltips[1] != after.Tooltips[1] {
		t.Fatalf("live details: %+v", live)
	}
	for _, status := range []any{nil, "invalid", map[string]any{}, map[string]any{"lastOperation": nil, "lastErrors": []any{}}, map[string]any{"lastOperation": "invalid", "lastErrors": []any{nil, "invalid", map[string]any{}}}} {
		i := item("gone")
		i.Object.Object["status"] = status
		v.Apply(source.Event{Type: source.Modified, Item: i}, t0.Add(2*time.Second))
		f, _ := v.Frame(t0.Add(2 * time.Second))
		for _, row := range f.Rows {
			if len(row.Tooltips) != 0 {
				t.Fatalf("stale details with status %v: %+v", status, row)
			}
		}
	}
}
