// Package manifest reads the objects of YAML (or JSON) manifests as
// kubectl apply -f does: documents separated by "---" lines, a List's items
// one by one, each object naming its apiVersion, kind and name. Pure.
package manifest

import (
	"fmt"
	"regexp"
	"strconv"
	"strings"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	kjson "k8s.io/apimachinery/pkg/util/json"
	sigsyaml "sigs.k8s.io/yaml"
)

// Object is one object of a manifest and the first line of its document
// that isn't blank or a comment (1-based; a List's items share their List's).
type Object struct {
	Object *unstructured.Unstructured
	Line   int
}

// serverSet are the metadata fields the API server sets. They're dropped,
// so YAML copied from an object (kubectl get -o yaml, another cluster's)
// applies as a manifest would: an apply may not set managedFields, and a
// resourceVersion or uid would make it a precondition on that one object.
var serverSet = []string{"managedFields", "resourceVersion", "uid", "creationTimestamp", "generation", "selfLink", "deletionTimestamp", "deletionGracePeriodSeconds"}

// Parse reads every object of a manifest text, in order. Documents with
// nothing but comments are skipped. An error names the line it's about.
func Parse(text string) ([]Object, error) {
	var out []Object
	for _, d := range documents(text) {
		line := content(d.text)
		if line < 0 {
			continue
		}
		d.line = d.start + line
		j, err := sigsyaml.YAMLToJSON([]byte(d.text))
		if err != nil {
			return nil, yamlError(err, d)
		}
		var v any
		if err := kjson.Unmarshal(j, &v); err != nil {
			return nil, fmt.Errorf("line %d: %w", d.line, err)
		}
		if v == nil {
			continue
		}
		m, ok := v.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("line %d: not an object (a map with apiVersion, kind and metadata)", d.line)
		}
		objs, err := expand(m, d.line)
		if err != nil {
			return nil, err
		}
		out = append(out, objs...)
	}
	return out, nil
}

// expand checks an object, or each item of a List.
func expand(m map[string]any, line int) ([]Object, error) {
	kind, _ := m["kind"].(string)
	items, ok := m["items"].([]any)
	if !ok || !strings.HasSuffix(kind, "List") {
		o, err := check(m, line)
		if err != nil {
			return nil, err
		}
		return []Object{o}, nil
	}
	out := make([]Object, 0, len(items))
	for i, it := range items {
		im, ok := it.(map[string]any)
		if !ok {
			return nil, fmt.Errorf("line %d: item %d of the %s is not an object", line, i+1, kind)
		}
		o, err := check(im, line)
		if err != nil {
			return nil, err
		}
		out = append(out, o)
	}
	return out, nil
}

func check(m map[string]any, line int) (Object, error) {
	u := &unstructured.Unstructured{Object: m}
	switch {
	case u.GetAPIVersion() == "" || u.GetKind() == "":
		return Object{}, fmt.Errorf("line %d: apiVersion and kind are needed", line)
	case u.GetName() == "" && u.GetGenerateName() != "":
		return Object{}, fmt.Errorf("line %d: %s has generateName but no name: an apply needs the name (each one would create another object)", line, u.GetKind())
	case u.GetName() == "":
		return Object{}, fmt.Errorf("line %d: %s has no metadata.name", line, u.GetKind())
	}
	if md, ok := m["metadata"].(map[string]any); ok {
		for _, f := range serverSet {
			delete(md, f)
		}
	}
	return Object{Object: u, Line: line}, nil
}

type document struct {
	text string
	// start is the document's first line in the text, line its first content line.
	start, line int
}

// documents splits a text at "---" lines (a separator may carry a comment),
// as YAML streams are split; JSON is one document.
func documents(text string) []document {
	var out []document
	var b strings.Builder
	start := 1
	for i, l := range strings.Split(text, "\n") {
		if separator(l) {
			out = append(out, document{text: b.String(), start: start})
			b.Reset()
			start = i + 2
			continue
		}
		b.WriteString(l)
		b.WriteByte('\n')
	}
	return append(out, document{text: b.String(), start: start})
}

func separator(l string) bool {
	rest, ok := strings.CutPrefix(strings.TrimSuffix(l, "\r"), "---")
	if !ok {
		return false
	}
	rest = strings.TrimSpace(rest)
	return rest == "" || strings.HasPrefix(rest, "#")
}

// content is the index of a document's first line that isn't blank or a
// comment; -1 if there is none.
func content(doc string) int {
	for i, l := range strings.Split(doc, "\n") {
		if t := strings.TrimSpace(l); t != "" && !strings.HasPrefix(t, "#") {
			return i
		}
	}
	return -1
}

var yamlLine = regexp.MustCompile(`line (\d+)`)

// yamlError makes a YAML error's line numbers, counted in its document, lines
// of the whole text; an error without one gets the document's.
func yamlError(err error, d document) error {
	msg := strings.TrimPrefix(err.Error(), "error converting YAML to JSON: ")
	if !yamlLine.MatchString(msg) {
		return fmt.Errorf("line %d: %s", d.line, msg)
	}
	return fmt.Errorf("%s", yamlLine.ReplaceAllStringFunc(msg, func(s string) string {
		n, _ := strconv.Atoi(strings.TrimPrefix(s, "line "))
		return "line " + strconv.Itoa(n+d.start-1)
	}))
}
