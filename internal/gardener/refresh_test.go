package gardener

import (
	"encoding/base64"
	"reflect"
	"strings"
	"testing"

	"k8s.io/client-go/tools/clientcmd"
)

func TestRefreshShoot(t *testing.T) {
	r, f, reg := testResolver(t)
	f.add(shoots, "garden-foo", "bar", shootObj("shoot--foo--bar", "soil"))
	f.add("configmaps", "garden-foo", "bar.ca-cluster", ca())
	o, err := r.Resolve(t.Context(), Target{Garden: "live", Namespace: "garden-foo", Shoot: "bar"})
	if err != nil {
		t.Fatal(err)
	}
	key := "shoot:live/garden-foo/bar/"
	before := reg[key].DeepCopy()
	// Changing the default access level must not strand the pane on its old key.
	r.Config.Gardens[0].AccessLevels.Shoots = "viewer"
	obj := shootObj("shoot--foo--bar", "soil")
	obj["status"].(map[string]any)["advertisedAddresses"] = []any{
		map[string]any{"name": "external", "url": "https://new.example"},
		map[string]any{"name": "internal", "url": "https://new.internal.example"},
	}
	f.add(shoots, "garden-foo", "bar", obj)
	f.add("configmaps", "garden-foo", "bar.ca-cluster", map[string]any{"data": map[string]any{"ca.crt": "rotated CA"}})
	if err := r.Refresh(t.Context(), key); err != nil {
		t.Fatal(err)
	}
	raw := reg[key]
	for suffix, server := range map[string]string{"": "https://new.example", "-internal": "https://new.internal.example"} {
		cl := raw.Clusters["live/shoot--foo--bar"+suffix]
		if cl == nil || cl.Server != server || string(cl.CertificateAuthorityData) != "rotated CA" {
			t.Fatalf("refreshed address %q: %+v", suffix, cl)
		}
	}
	if !reflect.DeepEqual(raw.Contexts, before.Contexts) || !reflect.DeepEqual(raw.AuthInfos, before.AuthInfos) || r.register(key, raw)+"/"+raw.CurrentContext != o.Cluster {
		t.Fatal("refresh changed the connection's contexts, credentials or reference")
	}
	// A failed refresh must leave the last usable target configuration intact.
	delete(f.objs, "configmaps/garden-foo/bar.ca-cluster")
	if err := r.Refresh(t.Context(), key); err == nil || reg[key] != raw {
		t.Fatalf("failed refresh replaced kubeconfig: %v", err)
	}
}

func TestRefreshSeed(t *testing.T) {
	for _, managed := range []bool{false, true} {
		name := "login secret"
		if managed {
			name = "managed"
		}
		t.Run(name, func(t *testing.T) {
			r, f, reg := testResolver(t)
			f.add(shoots, "garden-foo", "bar", shootObj("shoot--foo--bar", "soil"))
			update := func(server, cert string) {
				if managed {
					f.add(managedSeeds, "garden", "soil", map[string]any{"spec": map[string]any{"shoot": map[string]any{"name": "soil-shoot"}}})
					obj := shootObj("shoot--garden--soil-shoot", "root")
					obj["status"].(map[string]any)["advertisedAddresses"] = []any{map[string]any{"name": "external", "url": server}}
					f.add(shoots, "garden", "soil-shoot", obj)
					f.add("configmaps", "garden", "soil-shoot.ca-cluster", map[string]any{"data": map[string]any{"ca.crt": cert}})
				} else {
					login := `apiVersion: v1
kind: Config
current-context: soil
clusters: [{name: soil, cluster: {server: ` + server + `, certificate-authority-data: ` + base64.StdEncoding.EncodeToString([]byte(cert)) + `}}]
contexts: [{name: soil, context: {cluster: soil}}]
`
					f.add("secrets", "garden", "soil.login", map[string]any{"data": map[string]any{"kubeconfig": base64.StdEncoding.EncodeToString([]byte(login))}})
				}
			}
			update("https://old.example", "old CA")
			o, err := r.Resolve(t.Context(), Target{Garden: "live", Namespace: "garden-foo", Shoot: "bar", ControlPlane: true})
			if err != nil {
				t.Fatal(err)
			}
			// Reconnecting a shared seed must not follow one shoot to another seed.
			f.add(shoots, "garden-foo", "bar", shootObj("shoot--foo--bar", "elsewhere"))
			update("https://new.example", "rotated CA")
			key := "seed:live/soil"
			if err := r.Refresh(t.Context(), key); err != nil {
				t.Fatal(err)
			}
			raw := reg[key]
			cl := raw.Clusters[raw.Contexts[raw.CurrentContext].Cluster]
			if cl.Server != "https://new.example" || string(cl.CertificateAuthorityData) != "rotated CA" || r.register(key, raw)+"/"+raw.CurrentContext != o.Cluster {
				t.Fatalf("refreshed seed: %+v", raw)
			}
		})
	}
}

func TestRefreshGarden(t *testing.T) {
	r, _, reg := testResolver(t)
	file := r.Config.Gardens[0].Kubeconfig
	raw, err := clientcmd.LoadFromFile(file)
	if err != nil {
		t.Fatal(err)
	}
	raw.Clusters["v"].Server = "https://new.garden.example"
	if err := clientcmd.WriteToFile(*raw, file); err != nil {
		t.Fatal(err)
	}
	if err := r.Refresh(t.Context(), "garden:live"); err != nil {
		t.Fatal(err)
	}
	if got := reg["garden:live"].Clusters["v"].Server; got != "https://new.garden.example" {
		t.Fatalf("garden server = %q", got)
	}
	if err := r.Refresh(t.Context(), "garden:missing"); err == nil || !strings.Contains(err.Error(), "isn't in gardenctl") {
		t.Fatalf("missing garden: %v", err)
	}
	if err := r.Refresh(t.Context(), "unrelated"); err != nil {
		t.Fatal(err)
	}
}
