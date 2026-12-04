package gardener

import (
	"reflect"
	"testing"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
)

// A shoot's observability UIs: by URL or address name, ordered Plutono,
// VictoriaLogs, Prometheus; API servers, other UIs and non-web links aren't.
func TestDashboards(t *testing.T) {
	shoot := &unstructured.Unstructured{Object: map[string]any{"status": map[string]any{"advertisedAddresses": []any{
		map[string]any{"name": "external", "url": "https://api.bar.example"},
		map[string]any{"name": "logs", "url": "https://victoria-logs-bar.ingress.example"},
		map[string]any{"name": "plutono", "url": "https://gu-bar.ingress.example"},
		map[string]any{"name": "prometheus-cache", "url": "https://Prometheus-bar.ingress.example/graph"},
		map[string]any{"name": "prometheus", "url": "https://Prometheus-bar.ingress.example/graph"},
		map[string]any{"name": "alertmanager", "url": "https://alertmanager-bar.ingress.example"},
		map[string]any{"name": "prometheus-shoot", "url": "prometheus-shoot.svc"},
	}}}}
	want := []Dashboard{
		{"Plutono", "https://gu-bar.ingress.example"},
		{"VictoriaLogs", "https://victoria-logs-bar.ingress.example"},
		{"Prometheus", "https://Prometheus-bar.ingress.example/graph"},
	}
	if got := Dashboards(shoot); !reflect.DeepEqual(got, want) {
		t.Errorf("dashboards: %+v", got)
	}
	if got := Dashboards(&unstructured.Unstructured{Object: map[string]any{}}); got != nil {
		t.Errorf("no addresses: %+v", got)
	}
}

// A managed seed's shoot by its spec.shoot.name; an unmanaged seed has none.
func TestManagedSeedShoot(t *testing.T) {
	f := &fakeGarden{}
	f.add(managedSeeds, "garden", "registered", map[string]any{"spec": map[string]any{"shoot": map[string]any{"name": "loam"}}})
	f.add(shoots, "garden", "loam", shootObj("shoot--garden--loam", "soil"))
	got, err := ManagedSeedShoot(t.Context(), f, "g", "registered")
	if err != nil || got == nil || got.GetName() != "loam" {
		t.Fatalf("managed: %v %v", got, err)
	}
	if got, err := ManagedSeedShoot(t.Context(), f, "g", "soil"); err != nil || got != nil {
		t.Errorf("unmanaged: %v %v", got, err)
	}
}
