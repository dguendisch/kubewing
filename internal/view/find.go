package view

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/dguendisch/kubewing/internal/fieldpath"
	"github.com/dguendisch/kubewing/internal/pipeline"
)

// The find stage greps an object's fields instead of its row: every key and
// every scalar value is a cell (a secret's data as stored, base64). The
// MATCH column shows where it hit.

// FindColumn is the name of the column a find stage adds.
const FindColumn = "MATCH"

// findPlace is where the MATCH column goes among cols: after the column
// named after ("" = first), else right after NAME, else second.
func findPlace(cols []colSpec, after *string) int {
	return placeAfter(len(cols), func(i int) string { return cols[i].info.Name }, after)
}

// placeAfter is where a column goes among n named ones: behind after ("" =
// first), else (nil, or not among them) behind NAME.
func placeAfter(n int, name func(i int) string, after *string) int {
	find := func(want string) int {
		for i := range n {
			if strings.EqualFold(name(i), want) {
				return i + 1
			}
		}
		return 0
	}
	if after != nil {
		if *after == "" {
			return 0
		}
		if at := find(*after); at > 0 {
			return at
		}
	}
	if at := find("NAME"); at > 0 {
		return at
	}
	return min(1, n)
}

// SetFindAfter moves the MATCH column after another one (see Options.FindAfter).
func (v *View) SetFindAfter(after *string) {
	if after != nil {
		a := *after
		after = &a
	}
	v.opts.FindAfter = after
	if v.findCol >= 0 {
		v.setColumns(v.cols)
		v.markStep()
	}
}

// findHitsShown bounds the hits a MATCH cell's tooltip lists.
const findHitsShown = 50

// findExcluded are fields the find doesn't search: noise that would match
// nearly everything (sources strip managedFields already; a cached or past
// object may still have them).
func findExcluded(p fieldpath.Path) bool {
	if len(p) < 2 || p[0].Key != "metadata" {
		return false
	}
	switch {
	case len(p) == 2 && p[1].Key == "managedFields":
		return true
	case len(p) == 3 && p[1].Key == "annotations" && p[2].Key == "kubectl.kubernetes.io/last-applied-configuration":
		return true
	}
	return false
}

// findLeaf is one field of an object: its key (or "" for a list item) and,
// for a scalar, its value as YAML shows it.
type findLeaf struct {
	path   fieldpath.Path
	key    string
	value  string
	scalar bool
}

// findLeaves lists an object's fields depth first, map keys sorted (the
// YAML's order).
func findLeaves(obj map[string]any) []findLeaf {
	var out []findLeaf
	var walk func(p fieldpath.Path, key string, v any)
	walk = func(p fieldpath.Path, key string, v any) {
		if findExcluded(p) {
			return
		}
		switch x := v.(type) {
		case map[string]any:
			if key != "" {
				out = append(out, findLeaf{path: p, key: key})
			}
			keys := make([]string, 0, len(x))
			for k := range x {
				keys = append(keys, k)
			}
			slices.Sort(keys)
			for _, k := range keys {
				walk(append(p[:len(p):len(p)], fieldpath.Step{Key: k}), k, x[k])
			}
		case []any:
			if key != "" {
				out = append(out, findLeaf{path: p, key: key})
			}
			for i, s := range fieldpath.ItemSteps(x) {
				walk(append(p[:len(p):len(p)], s), "", x[i])
			}
		default:
			out = append(out, findLeaf{path: p, key: key, value: scalarText(x), scalar: true})
		}
	}
	walk(nil, "", obj)
	return out
}

func scalarText(v any) string {
	switch x := v.(type) {
	case nil:
		return "null"
	case string:
		return x
	case bool:
		return strconv.FormatBool(x)
	case int64:
		return strconv.FormatInt(x, 10)
	case float64:
		return strconv.FormatFloat(x, 'f', -1, 64)
	}
	return fmt.Sprint(v)
}

// findCells are the cells a find's terms are matched against: each field's
// key, then its value.
func findCells(leaves []findLeaf) []string {
	cells := make([]string, 0, 2*len(leaves))
	for _, l := range leaves {
		if l.key != "" {
			cells = append(cells, l.key)
		}
		if l.scalar {
			cells = append(cells, l.value)
		}
	}
	return cells
}

// findResult renders where the terms hit: their count and the first field
// as the cell (`3× spec.containers[name=web].image: nginx:1.25`), all of
// them (at most findHitsShown) as its tooltip, a line each.
func findResult(leaves []findLeaf, terms []pipeline.GrepTerm) (cell, tip string) {
	var hits []string
	n := 0
	for _, l := range leaves {
		value := l.scalar && pipeline.Hit(terms, l.value)
		if !value && !(l.key != "" && pipeline.Hit(terms, l.key)) {
			continue
		}
		n++
		if len(hits) < findHitsShown {
			hits = append(hits, hitText(l, terms, value))
		}
	}
	if n == 0 {
		return "", ""
	}
	// the count first: sorted by it (digit runs sort by value), then the first hit
	cell = fmt.Sprintf("%d× %s", n, hits[0])
	if n > 1 {
		tip = strings.Join(hits, "\n")
		if n > len(hits) {
			tip += fmt.Sprintf("\n… %d more", n-len(hits))
		}
	}
	return cell, tip
}

// hitTextMax bounds a hit's value: long ones show the part around the hit.
const hitTextMax = 120

// hitText is `path: value`, of a multi-line value the line that hit.
func hitText(l findLeaf, terms []pipeline.GrepTerm, valueHit bool) string {
	path := l.path.String()
	if !l.scalar {
		return path + ":"
	}
	v := l.value
	if strings.Contains(v, "\n") {
		lines := strings.Split(v, "\n")
		v = lines[0] + " …"
		if valueHit {
			for _, line := range lines {
				if pipeline.Hit(terms, line) {
					v = "… " + line + " …"
					break
				}
			}
		}
	}
	if r := []rune(v); len(r) > hitTextMax {
		at := 0
		if valueHit {
			at = firstHit(v, terms)
		}
		start := max(0, min(at-hitTextMax/3, len(r)-hitTextMax))
		v = string(r[start : start+hitTextMax])
		if start > 0 {
			v = "…" + v
		}
		if start+hitTextMax < len(r) {
			v += "…"
		}
	}
	return path + ": " + v
}

// firstHit is the rune offset of the earliest positive term in s (0 if none).
func firstHit(s string, terms []pipeline.GrepTerm) int {
	low := strings.ToLower(s)
	best := -1
	for _, t := range terms {
		if t.Not {
			continue
		}
		if i := strings.Index(low, t.Text); i >= 0 && (best < 0 || i < best) {
			best = i
		}
	}
	if best < 0 {
		return 0
	}
	return len([]rune(low[:best]))
}
