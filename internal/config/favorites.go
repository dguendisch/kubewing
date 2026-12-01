package config

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"
	"unicode"

	"go.yaml.in/yaml/v3"
)

// FavoritesFile is where the starred clusters are: in the config directory,
// not the state directory, so it's backed up and carried along with config.yaml.
const FavoritesFile = "favorites.yaml"

const favoritesHeader = "# Starred clusters of ⌘⇧O (⌘B), with their nicknames. Written by kubewing; hand edits and comments are kept."

// Favorite is a starred cluster, named as a recent one is (a kubeconfig's
// context, or a Gardener target; a shoot stands for its control plane too),
// with a nickname to type in ⌘⇧O and where it starts.
type Favorite struct {
	Nickname string `yaml:"nickname,omitempty"`
	// Kubeconfig are the files of a kubeconfig, ~/… for the home directory
	// (none: ~/.kube/config); Context its context ("": the current one).
	Kubeconfig []string `yaml:"kubeconfig,omitempty,flow"`
	Context    string   `yaml:"context,omitempty"`

	Garden    string `yaml:"garden,omitempty"`
	Project   string `yaml:"project,omitempty"`
	Namespace string `yaml:"namespace,omitempty"`
	Shoot     string `yaml:"shoot,omitempty"`
	Seed      string `yaml:"seed,omitempty"`

	Start *Start `yaml:"start,omitempty,flow"`
}

// Start is where a favorite opens: in a namespace ("*" all of them; a
// control plane always starts in its shoot's), listing a resource right
// away (none: ⌘O over the empty pane).
type Start struct {
	Namespace string `json:"namespace,omitempty" yaml:"namespace,omitempty"`
	Resource  string `json:"resource,omitempty" yaml:"resource,omitempty"`
}

// Cluster is the cluster f names, its paths' ~ expanded.
func (f Favorite) Cluster() Cluster {
	c := Cluster{Context: f.Context, Garden: f.Garden, Project: f.Project, Namespace: f.Namespace, Shoot: f.Shoot, Seed: f.Seed}
	for _, p := range f.Kubeconfig {
		c.Kubeconfig = append(c.Kubeconfig, ExpandHome(p))
	}
	return c
}

// FavoriteOf is the favorite naming c's line in ⌘⇧O: a control plane's is
// its shoot's, a Gardener target goes without its context name, paths
// under the home directory are written ~/… (another machine's home differs).
func FavoriteOf(c Cluster) Favorite {
	if c.Garden != "" {
		f := Favorite{Garden: c.Garden, Project: c.Project, Namespace: c.Namespace, Shoot: c.Shoot}
		if c.Shoot == "" {
			f.Seed = c.Seed
		}
		return f
	}
	f := Favorite{Context: c.Context}
	for _, p := range c.Kubeconfig {
		f.Kubeconfig = append(f.Kubeconfig, contractHome(p))
	}
	return f
}

// FavoriteIndex is the index of the favorite of c's line (a shoot's or its
// control plane's), -1 if it isn't starred.
func FavoriteIndex(favs []Favorite, c Cluster) int {
	c = lineOf(c)
	for i, f := range favs {
		if f.Cluster().Same(c) {
			return i
		}
	}
	return -1
}

// lineOf is c as compared with favorites: a shoot for both planes, its
// paths expanded and clean, as recent clusters have them.
func lineOf(c Cluster) Cluster {
	if c.Shoot != "" {
		c.ControlPlane = false
	}
	c.Used = time.Time{}
	if len(c.Kubeconfig) > 0 {
		files := make([]string, len(c.Kubeconfig))
		for i, p := range c.Kubeconfig {
			files[i] = filepath.Clean(ExpandHome(p))
		}
		c.Kubeconfig = files
	}
	return c
}

var nicknameRE = regexp.MustCompile(`^[\p{L}\p{N}._-]+$`)

// CheckNickname says what's wrong with a nickname: one word of letters,
// digits, ".", "_" and "-" ("" is none).
func CheckNickname(n string) error {
	if n != "" && !nicknameRE.MatchString(n) {
		return fmt.Errorf("nickname %q: one word of letters, digits, \".\", \"_\" and \"-\"", n)
	}
	return nil
}

// ExpandHome replaces a leading ~/ (or a lone ~) with the home directory.
func ExpandHome(p string) string {
	if p == "~" || strings.HasPrefix(p, "~/") {
		if h, err := os.UserHomeDir(); err == nil {
			return filepath.Join(h, p[1:])
		}
	}
	return p
}

func contractHome(p string) string {
	h, err := os.UserHomeDir()
	if err != nil || h == "" || !filepath.IsAbs(p) {
		return p
	}
	if rel, err := filepath.Rel(h, filepath.Clean(p)); err == nil && rel != ".." && !strings.HasPrefix(rel, "../") {
		return filepath.Join("~", rel)
	}
	return p
}

// FavoriteStore reads and writes dir/favorites.yaml, anew on every call, so
// hand edits apply right away and are never overwritten; dir "" keeps it in
// memory only.
type FavoriteStore struct {
	dir string

	mu  sync.Mutex
	mem []byte
}

// OpenFavorites is the store of dir/favorites.yaml.
func OpenFavorites(dir string) *FavoriteStore { return &FavoriteStore{dir: dir} }

// Path is the file's path ("" in memory).
func (s *FavoriteStore) Path() string {
	if s.dir == "" {
		return ""
	}
	return filepath.Join(s.dir, FavoritesFile)
}

// List returns the favorites in file order, and the file's problems: YAML
// that doesn't parse (no favorites then), an entry naming no cluster or
// with a nickname that isn't one word, a nickname used twice.
func (s *FavoriteStore) List() ([]Favorite, []string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	_, favs, problems, err := s.load()
	if err != nil {
		return nil, []string{err.Error()}
	}
	return favs, problems
}

// Save stars c's line (at the end) or edits its favorite: the nickname
// (one word, another favorite's in no case; "" none) and where it starts
// (nil or empty: as any pick). It returns the favorite as stored.
func (s *FavoriteStore) Save(c Cluster, nickname string, start *Start) (Favorite, error) {
	nickname = strings.TrimSpace(nickname)
	if err := CheckNickname(nickname); err != nil {
		return Favorite{}, err
	}
	start, err := cleanStart(start)
	if err != nil {
		return Favorite{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d, favs, _, err := s.load()
	if err != nil {
		return Favorite{}, err
	}
	i := FavoriteIndex(favs, c)
	for j, f := range favs {
		if j != i && nickname != "" && strings.EqualFold(f.Nickname, nickname) {
			return Favorite{}, fmt.Errorf("nickname %q is taken (%s)", nickname, favoriteName(f))
		}
	}
	if i < 0 {
		f := FavoriteOf(c)
		f.Nickname, f.Start = nickname, start
		var n yaml.Node
		if err := n.Encode(f); err != nil {
			return Favorite{}, err
		}
		d.seq.Style = 0 // "favorites: []" becomes a block list
		d.seq.Content = append(d.seq.Content, &n)
		return f, s.save(d)
	}
	f := favs[i]
	if f.Nickname == nickname && (f.Start == nil) == (start == nil) && (start == nil || *f.Start == *start) {
		return f, nil
	}
	m := d.seq.Content[i]
	if m.Kind != yaml.MappingNode {
		return Favorite{}, fmt.Errorf("%s:%d: not a mapping", FavoritesFile, m.Line)
	}
	var nick *yaml.Node
	if nickname != "" {
		nick = &yaml.Node{}
		nick.SetString(nickname)
	}
	setKey(m, "nickname", nick, true)
	var sn *yaml.Node
	if start != nil {
		sn = &yaml.Node{}
		if err := sn.Encode(start); err != nil {
			return Favorite{}, err
		}
		sn.Style = yaml.FlowStyle
	}
	setKey(m, "start", sn, false)
	f.Nickname, f.Start = nickname, start
	return f, s.save(d)
}

// cleanStart trims a start; nil when it has neither namespace nor resource.
// Each is one word, "*" all namespaces.
func cleanStart(st *Start) (*Start, error) {
	if st == nil {
		return nil, nil
	}
	c := Start{Namespace: strings.TrimSpace(st.Namespace), Resource: strings.TrimSpace(st.Resource)}
	if strings.ContainsFunc(c.Namespace, unicode.IsSpace) {
		return nil, fmt.Errorf("namespace %q: one word (* all)", c.Namespace)
	}
	if strings.ContainsFunc(c.Resource, unicode.IsSpace) {
		return nil, fmt.Errorf("resource %q: one word", c.Resource)
	}
	if c == (Start{}) {
		return nil, nil
	}
	return &c, nil
}

// Remove unstars c's line; one not starred is a no-op.
func (s *FavoriteStore) Remove(c Cluster) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	d, favs, _, err := s.load()
	if err != nil {
		return err
	}
	i := FavoriteIndex(favs, c)
	if i < 0 {
		return nil
	}
	d.seq.Content = append(d.seq.Content[:i], d.seq.Content[i+1:]...)
	return s.save(d)
}

// favoriteName is how a problem names a favorite: its shoot, seed, project,
// garden or context.
func favoriteName(f Favorite) string {
	for _, n := range []string{f.Shoot, f.Seed, f.Project, f.Namespace, f.Garden, f.Context} {
		if n != "" {
			return n
		}
	}
	if len(f.Kubeconfig) > 0 {
		return f.Kubeconfig[0]
	}
	return "the current context"
}

// setKey sets a mapping's key to value, where it is, else first or last;
// nil removes it.
func setKey(m *yaml.Node, key string, value *yaml.Node, first bool) {
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value != key {
			continue
		}
		if value == nil {
			m.Content = append(m.Content[:i], m.Content[i+2:]...)
		} else {
			// comments on the old value stay with the key
			value.LineComment = m.Content[i+1].LineComment
			m.Content[i+1] = value
		}
		return
	}
	if value == nil {
		return
	}
	k := &yaml.Node{}
	k.SetString(key)
	if first {
		m.Content = append([]*yaml.Node{k, value}, m.Content...)
	} else {
		m.Content = append(m.Content, k, value)
	}
}

// favoritesDoc is the parsed file: the document and its favorites list.
type favoritesDoc struct {
	doc *yaml.Node
	seq *yaml.Node
}

func (s *FavoriteStore) read() ([]byte, error) {
	if s.dir == "" {
		return s.mem, nil
	}
	b, err := os.ReadFile(filepath.Join(s.dir, FavoritesFile))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	return b, err
}

// load parses the file; a file that doesn't parse is an error, so a write
// never replaces what a hand edit broke.
func (s *FavoriteStore) load() (favoritesDoc, []Favorite, []string, error) {
	b, err := s.read()
	if err != nil {
		return favoritesDoc{}, nil, nil, err
	}
	d, err := parseFavorites(b)
	if err != nil {
		return favoritesDoc{}, nil, nil, fmt.Errorf("%s: %w", FavoritesFile, err)
	}
	var favs []Favorite
	var problems []string
	nicks := map[string]int{}
	for _, n := range d.seq.Content {
		var f Favorite
		if err := n.Decode(&f); err != nil {
			return favoritesDoc{}, nil, nil, fmt.Errorf("%s:%d: %w", FavoritesFile, n.Line, err)
		}
		switch {
		case f.Garden == "" && f.Context == "" && len(f.Kubeconfig) == 0:
			problems = append(problems, fmt.Sprintf("%s:%d: names no cluster (garden, or kubeconfig and context)", FavoritesFile, n.Line))
		case CheckNickname(f.Nickname) != nil:
			problems = append(problems, fmt.Sprintf("%s:%d: %v", FavoritesFile, n.Line, CheckNickname(f.Nickname)))
		case f.Nickname != "":
			k := strings.ToLower(f.Nickname)
			if line, ok := nicks[k]; ok {
				problems = append(problems, fmt.Sprintf("%s:%d: nickname %q again (line %d)", FavoritesFile, n.Line, f.Nickname, line))
			} else {
				nicks[k] = n.Line
			}
		}
		favs = append(favs, f)
	}
	return d, favs, problems, nil
}

func parseFavorites(b []byte) (favoritesDoc, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(b, &doc); err != nil {
		return favoritesDoc{}, err
	}
	if doc.Kind == 0 {
		// empty, or only comments: those stay on top
		head := strings.TrimSpace(string(b))
		if head == "" {
			head = favoritesHeader
		}
		doc = yaml.Node{Kind: yaml.DocumentNode, HeadComment: head, Content: []*yaml.Node{{Kind: yaml.MappingNode, Tag: "!!map"}}}
	}
	if len(doc.Content) != 1 || doc.Content[0].Kind != yaml.MappingNode {
		return favoritesDoc{}, errors.New("not a mapping with a favorites list")
	}
	m := doc.Content[0]
	for i := 0; i+1 < len(m.Content); i += 2 {
		if m.Content[i].Value != "favorites" {
			continue
		}
		v := m.Content[i+1]
		if v.Kind == yaml.ScalarNode && v.Tag == "!!null" {
			*v = yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq", HeadComment: v.HeadComment, LineComment: v.LineComment, FootComment: v.FootComment, Line: v.Line}
		}
		if v.Kind != yaml.SequenceNode {
			return favoritesDoc{}, fmt.Errorf("line %d: favorites is not a list", v.Line)
		}
		return favoritesDoc{doc: &doc, seq: v}, nil
	}
	var k yaml.Node
	k.SetString("favorites")
	seq := &yaml.Node{Kind: yaml.SequenceNode, Tag: "!!seq"}
	m.Content = append(m.Content, &k, seq)
	return favoritesDoc{doc: &doc, seq: seq}, nil
}

func (s *FavoriteStore) save(d favoritesDoc) error {
	var buf bytes.Buffer
	enc := yaml.NewEncoder(&buf)
	enc.SetIndent(2)
	if err := enc.Encode(d.doc); err != nil {
		return err
	}
	if err := enc.Close(); err != nil {
		return err
	}
	if s.dir == "" {
		s.mem = buf.Bytes()
		return nil
	}
	return writeThrough(s.dir, FavoritesFile, buf.String())
}
