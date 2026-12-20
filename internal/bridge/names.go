package bridge

import (
	"context"
	"errors"
	"sort"

	"github.com/dguendisch/kubewing/internal/fetch"
)

// nameLimit bounds the names one list sends to the palette: past it, the
// palette asks to narrow down (a namespace) instead.
const nameLimit = 5000

// ObjectName is one object of a type, for completion.
type ObjectName struct {
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
}

// ObjectNames are the objects of a type for the palette's name completion.
type ObjectNames struct {
	Names []ObjectName `json:"names"`
	// Loading is true until the first list answered.
	Loading bool `json:"loading,omitempty"`
	// Error of the last list (Names are the last good ones, if any).
	Error string `json:"error,omitempty"`
	// Truncated: more than nameLimit; Names has the first ones.
	Truncated bool `json:"truncated,omitempty"`
}

type namesKey struct{ cluster, resource, namespace string }

type namesList struct {
	names     []ObjectName
	truncated bool
}

var errUntracked = errors.New("not connected yet")

// namesCache is created on first use (tests build Services without it).
func (s *Service) namesCache() *fetch.Cache[namesKey, namesList] {
	s.namesOnce.Do(func() {
		s.names = fetch.New(func(ctx context.Context, k namesKey) (namesList, error) {
			rel, err := s.relator()
			if err != nil {
				return namesList{}, err
			}
			objs, err := rel.ListMetadata(ctx, k.cluster, k.resource, k.namespace, "", "")
			if err != nil {
				return namesList{}, err
			}
			out := namesList{names: make([]ObjectName, 0, min(len(objs), nameLimit))}
			for _, o := range objs {
				out.names = append(out.names, ObjectName{Namespace: o.GetNamespace(), Name: o.GetName()})
			}
			sort.Slice(out.names, func(i, j int) bool {
				a, b := out.names[i], out.names[j]
				return a.Namespace < b.Namespace || (a.Namespace == b.Namespace && a.Name < b.Name)
			})
			if len(out.names) > nameLimit {
				out.names, out.truncated = out.names[:nameLimit], true
			}
			return out, nil
		}, fetch.Options{Now: s.opts.Clock.Now})
	})
	return s.names
}

// ObjectNames lists the names of a type's objects ("" namespace = all) for
// completion, metadata only, in the background: what is known is returned at
// once (Loading until the first list), refreshed when older than half a
// minute; poll while Loading. Only for contexts a pane or an explicit open
// connected (as the catalog): completing never starts a connection or login.
func (s *Service) ObjectNames(cluster, resource, namespace string) ObjectNames {
	if resource == "" {
		return ObjectNames{Names: []ObjectName{}}
	}
	if s.opts.Catalog == nil || !s.opts.Catalog.Tracked(cluster) {
		return ObjectNames{Names: []ObjectName{}, Error: errUntracked.Error()}
	}
	st := s.namesCache().Get(namesKey{cluster, resource, namespace})
	out := ObjectNames{Names: st.Value.names, Loading: st.Loading, Truncated: st.Value.truncated}
	if out.Names == nil {
		out.Names = []ObjectName{}
	}
	if st.Err != nil {
		out.Error = st.Err.Error()
	}
	return out
}
