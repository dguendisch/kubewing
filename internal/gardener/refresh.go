package gardener

import (
	"context"
	"fmt"
	"strings"
)

// Refresh rebuilds a kubeconfig registered by this package under key, keeping
// its reference so existing panes can reconnect. File-backed and unrelated
// configs have no such key and are left alone. A control plane shares its
// seed's key: refresh that seed, without moving other panes to a different seed.
func (r *Resolver) Refresh(ctx context.Context, key string) error {
	kind, id, _ := strings.Cut(key, ":")
	parts := strings.Split(id, "/")
	var gardenName, namespace, name, level string
	switch kind {
	case "garden":
		_, _, err := r.GardenCluster(id)
		return err
	case "seed":
		if len(parts) < 2 {
			return fmt.Errorf("invalid seed kubeconfig key %q", key)
		}
		gardenName, name = strings.Join(parts[:len(parts)-1], "/"), parts[len(parts)-1]
	case "shoot":
		if len(parts) < 4 {
			return fmt.Errorf("invalid shoot kubeconfig key %q", key)
		}
		gardenName = strings.Join(parts[:len(parts)-3], "/")
		namespace, name, level = parts[len(parts)-3], parts[len(parts)-2], parts[len(parts)-1]
	default:
		return nil
	}
	if r.Lookup == nil {
		return fmt.Errorf("no Gardener lookup available")
	}
	garden, g, err := r.GardenCluster(gardenName)
	if err != nil {
		return err
	}
	if kind == "seed" {
		_, _, err := r.seed(ctx, garden, g, name)
		return err
	}
	shoot, err := r.findShoot(ctx, garden, Target{Namespace: namespace, Shoot: name})
	if err != nil {
		return err
	}
	// The access level is part of a shoot connection's identity. A changed
	// gardenctl default must not create a different reference on reconnect.
	raw, err := r.shootKubeconfig(ctx, garden, g, shoot, g.Identity+"/"+technicalID(shoot), level)
	if err != nil {
		return err
	}
	r.register(key, raw)
	return nil
}
