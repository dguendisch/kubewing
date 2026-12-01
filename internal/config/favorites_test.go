package config

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestFavoritesKeepHandEdits(t *testing.T) {
	dir := t.TempDir()
	hand := "# mine\nfavorites:\n  # the dev landscape\n  - nickname: dv\n    garden: dev   # its garden\n    project: foo\n    shoot: bar\n"
	if err := os.WriteFile(filepath.Join(dir, FavoritesFile), []byte(hand), 0o600); err != nil {
		t.Fatal(err)
	}
	s := OpenFavorites(dir)
	// a control plane saves its shoot's line: the one starred, edited in place
	if f, err := s.Save(Cluster{Garden: "dev", Project: "foo", Shoot: "bar", ControlPlane: true, Context: "dev/shoot--foo--bar"}, "dv", &Start{Namespace: " kube-system "}); err != nil || f.Nickname != "dv" || *f.Start != (Start{Namespace: "kube-system"}) {
		t.Fatalf("edited: %+v %v", f, err)
	}
	kind := Cluster{Kubeconfig: []string{"/elsewhere/kc"}, Context: "kind"}
	if _, err := s.Save(kind, "k", &Start{Namespace: "default", Resource: "deploy"}); err != nil {
		t.Fatal(err)
	}
	b, _ := os.ReadFile(filepath.Join(dir, FavoritesFile))
	for _, want := range []string{"# mine", "# the dev landscape", "# its garden", "    shoot: bar\n    start: {namespace: kube-system}\n", "- nickname: k\n    kubeconfig: [/elsewhere/kc]\n    context: kind\n    start: {namespace: default, resource: deploy}\n"} {
		if !strings.Contains(string(b), want) {
			t.Errorf("missing %q in:\n%s", want, b)
		}
	}
	favs, problems := s.List()
	if len(problems) != 0 || len(favs) != 2 || favs[1].Start == nil || favs[1].Start.Resource != "deploy" {
		t.Fatalf("listed: %+v %v", favs, problems)
	}

	// nicknames: one word, unique in any case; "" none, as an empty start
	if _, err := s.Save(kind, "DV", nil); err == nil || !strings.Contains(err.Error(), "taken") {
		t.Errorf("taken nickname: %v", err)
	}
	if _, err := s.Save(kind, "two words", nil); err == nil {
		t.Error("two words accepted")
	}
	if _, err := s.Save(kind, "k", &Start{Resource: "pods x"}); err == nil {
		t.Error("two-word resource accepted")
	}
	if favs, _ := s.List(); favs[1].Nickname != "k" || favs[1].Start.Resource != "deploy" {
		t.Errorf("a refused save wrote: %+v", favs[1])
	}
	if _, err := s.Save(kind, "", &Start{}); err != nil {
		t.Fatal(err)
	}
	if favs, _ := s.List(); favs[1].Nickname != "" || favs[1].Start != nil {
		t.Errorf("nickname and start kept: %+v", favs[1])
	}
	if b, _ := os.ReadFile(filepath.Join(dir, FavoritesFile)); strings.Contains(string(b), "context: kind\n    start") {
		t.Errorf("start kept:\n%s", b)
	}
	if err := s.Remove(Cluster{Garden: "dev", Project: "foo", Shoot: "bar"}); err != nil {
		t.Fatal(err)
	}
	if favs, _ := s.List(); len(favs) != 1 || favs[0].Context != "kind" {
		t.Errorf("removed: %+v", favs)
	}
}

func TestFavoritesProblems(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, FavoritesFile)
	if err := os.WriteFile(path, []byte("favorites:\n- {nickname: a, context: x}\n- {nickname: A, context: y}\n- {nickname: 'a b', context: z}\n- {project: p}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := OpenFavorites(dir)
	favs, problems := s.List()
	if len(favs) != 4 || len(problems) != 3 || !strings.Contains(problems[0], `:3: nickname "A" again (line 2)`) || !strings.Contains(problems[2], ":5: names no cluster") {
		t.Fatalf("problems: %+v %q", favs, problems)
	}
	// a file a hand edit broke is never overwritten
	broken := "favorites: [\n"
	if err := os.WriteFile(path, []byte(broken), 0o600); err != nil {
		t.Fatal(err)
	}
	if favs, problems := s.List(); len(favs) != 0 || len(problems) != 1 {
		t.Errorf("broken: %+v %v", favs, problems)
	}
	if _, err := s.Save(Cluster{Context: "c"}, "", nil); err == nil {
		t.Error("starred into a broken file")
	}
	if b, _ := os.ReadFile(path); string(b) != broken {
		t.Errorf("broken file rewritten: %q", b)
	}
}

func TestFavoritesFileAndPaths(t *testing.T) {
	home := t.TempDir()
	t.Setenv("HOME", home)
	// a dotfiles symlink is written where it points; an only-comments file keeps them
	real := filepath.Join(t.TempDir(), "favorites.yaml")
	if err := os.WriteFile(real, []byte("# synced\n"), 0o640); err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	if err := os.Symlink(real, filepath.Join(dir, FavoritesFile)); err != nil {
		t.Fatal(err)
	}
	s := OpenFavorites(dir)
	recent := Cluster{Kubeconfig: []string{filepath.Join(home, ".kube", "config")}, Context: "c"}
	if _, err := s.Save(recent, "", nil); err != nil {
		t.Fatal(err)
	}
	if fi, err := os.Lstat(filepath.Join(dir, FavoritesFile)); err != nil || fi.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("symlink replaced: %v", err)
	}
	b, _ := os.ReadFile(real)
	if !strings.HasPrefix(string(b), "# synced\n") || !strings.Contains(string(b), "kubeconfig: [~/.kube/config]") {
		t.Errorf("written: %s", b)
	}
	if fi, _ := os.Stat(real); fi.Mode().Perm() != 0o640 {
		t.Errorf("mode: %v", fi.Mode())
	}
	// ~/… names the same cluster as the recent entry's absolute path
	favs, _ := s.List()
	if FavoriteIndex(favs, recent) != 0 || FavoriteIndex(favs, Cluster{Kubeconfig: []string{"~/.kube/config"}, Context: "c"}) != 0 {
		t.Errorf("not found by path: %+v", favs)
	}

	// no directory: in memory
	m := OpenFavorites("")
	if _, err := m.Save(Cluster{Garden: "g"}, "", nil); err != nil {
		t.Fatal(err)
	}
	if favs, _ := m.List(); len(favs) != 1 || m.Path() != "" {
		t.Errorf("in memory: %+v", favs)
	}
}
