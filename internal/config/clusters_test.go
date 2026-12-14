package config

import (
	"fmt"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestRecentClusterLimit(t *testing.T) {
	for _, tt := range []struct {
		value string
		want  int
		bad   bool
	}{
		{"", DefaultRecentClusters, false},
		{"0", DefaultRecentClusters, false},
		{"1", 1, false},
		{"250", 250, false},
		{"10000", MaxRecentClusters, false},
		{"-1", DefaultRecentClusters, true},
		{"10001", DefaultRecentClusters, true},
	} {
		t.Run("limit="+tt.value, func(t *testing.T) {
			text := "metrics: {gauges: dial}\n"
			if tt.value != "" {
				text += "clusters: {recentLimit: " + tt.value + "}\n"
			}
			e := Load(write(t, map[string]string{File: text}))
			if e.Config.Clusters.RecentLimit != tt.want || e.Config.Clusters.Limit() != tt.want || e.Config.Metrics.Gauges != "dial" {
				t.Fatalf("config: %+v", e.Config)
			}
			if tt.bad {
				if len(e.Errors) != 1 || !strings.Contains(e.Errors[0], "clusters.recentLimit") {
					t.Fatalf("errors: %v", e.Errors)
				}
			} else if len(e.Errors) != 0 {
				t.Fatalf("errors: %v", e.Errors)
			}
			if want := map[bool]int{false: tt.want, true: MaxRecentClusters}[tt.bad]; e.StoreLimit() != want {
				t.Fatalf("store limit %d, want %d", e.StoreLimit(), want)
			}
		})
	}
}

func TestStoreLimitKeepsClustersOnBrokenConfig(t *testing.T) {
	if e := Load(write(t, map[string]string{File: "clusters: {recentLimit: 2000\n"})); len(e.Errors) == 0 || e.StoreLimit() != MaxRecentClusters {
		t.Fatalf("unparsable config: limit %d, errors %v", e.StoreLimit(), e.Errors)
	}
	if e := Load(write(t, map[string]string{})); e.StoreLimit() != DefaultRecentClusters {
		t.Fatalf("no config: limit %d", e.StoreLimit())
	}
}

func TestClusterStoreLimit(t *testing.T) {
	for _, limit := range []int{1, 3, 150} {
		t.Run(fmt.Sprint(limit), func(t *testing.T) {
			dir := t.TempDir()
			s := OpenClusters(dir, limit)
			for i := range limit + 2 {
				if err := s.Add(Cluster{Context: fmt.Sprint("c", i)}); err != nil {
					t.Fatal(err)
				}
			}
			// A restart keeps the configured count, including histories above 100.
			s = OpenClusters(dir, limit)
			if got := s.List(); len(got) != limit || got[0].Context != fmt.Sprint("c", limit+1) || got[limit-1].Context != "c2" {
				t.Fatalf("reopened: %+v", got)
			}
			if got := OpenClusters(dir, 1).List(); len(got) != 1 || got[0].Context != fmt.Sprint("c", limit+1) {
				t.Fatalf("load with smaller limit: %+v", got)
			}
			if err := s.SetLimit(1); err != nil {
				t.Fatal(err)
			}
			// Lowering the running limit persists pruning, even without another Add.
			if got := OpenClusters(dir, limit).List(); len(got) != 1 {
				t.Fatalf("saved after lowering: %d entries", len(got))
			}
			if err := s.SetLimit(3); err != nil {
				t.Fatal(err)
			}
			for _, name := range []string{"new-a", "new-b", "new-c"} {
				if err := s.Add(Cluster{Context: name}); err != nil {
					t.Fatal(err)
				}
			}
			if got := OpenClusters(dir, 3).List(); len(got) != 3 || got[0].Context != "new-c" || got[2].Context != "new-a" {
				t.Fatalf("raised limit: %+v", got)
			}
		})
	}
}

func TestClusters(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "kw")
	s := OpenClusters(dir, DefaultRecentClusters)
	at := time.Date(2026, 11, 2, 10, 0, 0, 0, time.UTC)
	for i := range DefaultRecentClusters + 5 {
		if err := s.Add(Cluster{Kubeconfig: []string{"/k"}, Context: fmt.Sprint("c", i), Used: at.Add(time.Duration(i) * time.Hour)}); err != nil {
			t.Fatal(err)
		}
	}
	shoot := Cluster{Garden: "g", Namespace: "garden-p", Shoot: "s", Context: "g/shoot--p--s", Used: at.Add(200 * time.Hour)}
	_ = s.Add(shoot)
	got := s.List()
	if len(got) != DefaultRecentClusters || got[0].Shoot != "s" || got[1].Context != "c104" || got[DefaultRecentClusters-1].Context != "c6" {
		t.Fatalf("list: %d, first %+v, last %+v", len(got), got[0], got[len(got)-1])
	}
	// the same target by its project's name is the same cluster: moved up, not repeated
	_ = s.Add(Cluster{Kubeconfig: []string{"/k"}, Context: "c50", Used: at.Add(300 * time.Hour)})
	again := Cluster{Garden: "g", Project: "p", Namespace: "garden-p", Shoot: "s", Used: at.Add(400 * time.Hour)}
	_ = s.Add(again)
	got = OpenClusters(dir, DefaultRecentClusters).List()
	if len(got) != DefaultRecentClusters || got[0].Project != "p" || got[1].Context != "c50" {
		t.Errorf("reloaded: %d %+v %+v", len(got), got[0], got[1])
	}
	// the control plane is another cluster
	if (Cluster{Garden: "g", Namespace: "garden-p", Shoot: "s", ControlPlane: true}).Same(shoot) {
		t.Error("control plane same as shoot")
	}
	// within a minute: not written again
	_ = s.Add(Cluster{Garden: "g", Project: "p", Namespace: "garden-p", Shoot: "s", Used: at.Add(400*time.Hour + time.Second)})
	if !s.List()[0].Used.Equal(again.Used) {
		t.Error("rewritten within a minute")
	}
	_ = s.Remove(Cluster{Kubeconfig: []string{"/k"}, Context: "c50"})
	if got := OpenClusters(dir, DefaultRecentClusters).List(); len(got) != DefaultRecentClusters-1 || got[1].Context == "c50" {
		t.Errorf("removed: %d %+v", len(got), got[1])
	}
	if err := OpenClusters("", DefaultRecentClusters).Add(shoot); err != nil {
		t.Errorf("in memory: %v", err)
	}
}
