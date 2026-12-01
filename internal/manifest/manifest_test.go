package manifest

import (
	"strconv"
	"strings"
	"testing"
)

func TestParseDocuments(t *testing.T) {
	text := `# leading comment, then an empty document
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: a
  namespace: shop
  resourceVersion: "7"
  uid: 1234
  creationTimestamp: "2026-01-01T10:00:00Z"
  managedFields: [{manager: kubectl}]
  labels: {app: web}
data: {replicas: "3"}
--- # the second
apiVersion: apps/v1
kind: Deployment
metadata: {name: b}
spec: {replicas: 10000000000}
---
---
{"apiVersion": "v1", "kind": "List", "items": [
  {"apiVersion": "v1", "kind": "Secret", "metadata": {"name": "c"}},
  {"apiVersion": "v1", "kind": "Namespace", "metadata": {"name": "d"}}
]}
`
	objs, err := Parse(text)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, o := range objs {
		got = append(got, o.Object.GetKind()+"/"+o.Object.GetName()+"@"+strconv.Itoa(o.Line))
	}
	if want := "ConfigMap/a@3 Deployment/b@15 Secret/c@21 Namespace/d@21"; strings.Join(got, " ") != want {
		t.Errorf("objects = %v, want %s", got, want)
	}
	// what the server sets is dropped, the rest kept as written
	md := objs[0].Object.Object["metadata"].(map[string]any)
	for _, f := range []string{"resourceVersion", "uid", "creationTimestamp", "managedFields"} {
		if _, ok := md[f]; ok {
			t.Errorf("metadata.%s kept", f)
		}
	}
	if objs[0].Object.GetNamespace() != "shop" || objs[0].Object.GetLabels()["app"] != "web" {
		t.Errorf("metadata = %v", md)
	}
	// integers stay integers (no float64 rounding)
	if r := objs[1].Object.Object["spec"].(map[string]any)["replicas"]; r != int64(10000000000) {
		t.Errorf("replicas = %#v", r)
	}
}

func TestParseNothing(t *testing.T) {
	for _, text := range []string{"", "\n", "# only a comment\n---\n# and another\n", "---\n---\n", "null\n"} {
		objs, err := Parse(text)
		if err != nil || len(objs) != 0 {
			t.Errorf("%q: %v, %v", text, objs, err)
		}
	}
}

func TestParseErrors(t *testing.T) {
	for _, c := range []struct{ text, want string }{
		{"apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: a\n---\napiVersion: v1\nkind: [\n", "yaml: line 8"},
		{"apiVersion: v1\nkind: ConfigMap\nmetadata: {name: a}\n---\n- just\n- a list\n", "line 5: not an object"},
		{"metadata: {name: a}\n", "line 1: apiVersion and kind are needed"},
		{"apiVersion: v1\nkind: Pod\nmetadata: {generateName: web-}\n", "generateName but no name"},
		{"---\n# a comment first\napiVersion: v1\nkind: Pod\nmetadata: {}\n", "line 3: Pod has no metadata.name"},
		{"apiVersion: v1\nkind: List\nitems: [1]\n", "item 1 of the List is not an object"},
	} {
		_, err := Parse(c.text)
		if err == nil || !strings.Contains(err.Error(), c.want) {
			t.Errorf("%q: %v, want %q", c.text, err, c.want)
		}
	}
}
