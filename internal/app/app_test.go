package app

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/dguendisch/kubewing/internal/bridge"
	"github.com/dguendisch/kubewing/internal/source"
	"github.com/dguendisch/kubewing/internal/tape"
)

func newTestApp(t *testing.T) *App {
	t.Helper()
	// Dispatch tests invoke every method, including GCloudLoginStart. Never
	// let them find installed commands or leave sessions using the restored PATH.
	t.Setenv("PATH", t.TempDir())
	svc := bridge.New(source.NewRegistry(&tape.Opener{Tapes: map[string]*tape.Tape{}}), bridge.NewHub(), bridge.Options{})
	t.Cleanup(svc.Shutdown) // before t.Setenv restores PATH
	a := New(svc)
	a.ContextsFn = func(string) (bridge.ContextList, error) {
		return bridge.ContextList{Contexts: []string{"c"}, Current: "c"}, nil
	}
	return a
}

// Every method Wails binds must also be callable over the WebSocket
// transport: args decode into the parameter types and the call goes through.
func TestEveryMethodDispatches(t *testing.T) {
	a := newTestApp(t)
	typ := reflect.TypeOf(a)
	for i := range typ.NumMethod() {
		m := typ.Method(i)
		var args []json.RawMessage
		first := 1
		if m.Type.NumIn() > 1 && m.Type.In(1) == reflect.TypeFor[context.Context]() {
			first = 2 // the calling window, which Dispatch passes itself
		}
		for j := first; j < m.Type.NumIn(); j++ {
			b, err := json.Marshal(reflect.Zero(m.Type.In(j)).Interface())
			if err != nil {
				t.Fatal(err)
			}
			args = append(args, b)
		}
		_, err := bridge.Dispatch(a, m.Name, args)
		if err != nil && (strings.Contains(err.Error(), "unknown method") || strings.Contains(err.Error(), "argument")) {
			t.Errorf("%s: %v", m.Name, err)
		}
	}
}

func TestDispatchErrors(t *testing.T) {
	a := newTestApp(t)
	for _, tc := range []struct {
		method string
		args   []string
		want   string
	}{
		{"Nope", nil, "unknown method"},
		{"svc", nil, "unknown method"},
		{"Close", nil, "want 1 arguments, got 0"},
		{"Close", []string{`42`}, "argument 0"},
		{"SetViewport", []string{`"p1"`, `"x"`, `1`}, "argument 1"},
	} {
		var args []json.RawMessage
		for _, s := range tc.args {
			args = append(args, json.RawMessage(s))
		}
		_, err := bridge.Dispatch(a, tc.method, args)
		if err == nil || !strings.Contains(err.Error(), tc.want) {
			t.Errorf("%s(%v): got %v, want %q", tc.method, tc.args, err, tc.want)
		}
	}
	// a cluster entry the frontend builds itself (a header's breadcrumb, ⌘⇧O's toggle) sends Go's
	// zero time as used (neverUsed in transport/types.ts): "" can't be parsed and fails the call
	entry := func(used string) []json.RawMessage {
		return []json.RawMessage{json.RawMessage(`{"garden":"live","seed":"aws","used":` + used + `,"from":"jump","rule":{"context":"","confirm":[]}}`)}
	}
	if _, err := bridge.Dispatch(a, "OpenCluster", entry(`"0001-01-01T00:00:00Z"`)); err != nil && strings.Contains(err.Error(), "argument") {
		t.Errorf("OpenCluster with the zero time: %v", err)
	}
	if _, err := bridge.Dispatch(a, "OpenCluster", entry(`""`)); err == nil || !strings.Contains(err.Error(), "argument") {
		t.Errorf("OpenCluster with an empty time: %v, want an argument error", err)
	}
	res, err := bridge.Dispatch(a, "Contexts", []json.RawMessage{json.RawMessage(`""`)})
	if err != nil || res.(bridge.ContextList).Current != "c" {
		t.Errorf("Contexts: %v, %v", res, err)
	}
}

// The frontend's menus reach MenuFn as sent; without one (headless) SetMenu is a no-op.
func TestSetMenu(t *testing.T) {
	a := newTestApp(t)
	a.SetMenu([]Menu{{Title: "x"}}) // MenuFn nil: must not panic
	var got []Menu
	a.MenuFn = func(m []Menu) { got = m }
	args := []json.RawMessage{json.RawMessage(`[{"title":"Pane","items":[{"label":"Split Down","command":"pane.splitDown","accelerator":"CmdOrCtrl+d"},null,{"label":"Settings","items":[{"label":"General…","command":"config.edit"}]}]}]`)}
	if _, err := bridge.Dispatch(a, "SetMenu", args); err != nil {
		t.Fatal(err)
	}
	want := []Menu{{Title: "Pane", Items: []*MenuItem{{Label: "Split Down", Command: "pane.splitDown", Accelerator: "CmdOrCtrl+d"}, nil, {Label: "Settings", Items: []*MenuItem{{Label: "General…", Command: "config.edit"}}}}}}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("got %+v, want %+v", got, want)
	}
}
