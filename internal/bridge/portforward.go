package bridge

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"

	"github.com/dguendisch/kubewing/internal/source"
)

// A port-forward is supervised for as long as it's listed: when it loses
// its connection (the network, the pod gone, the pod refusing a
// connection: client-go ends the whole forward then), it's lost, and
// re-established on the same local ports, automatically with a backoff
// (portForward.reconnect, default on) or by hand (PortForwardRetry). A
// service's forward picks its pod anew each time, so it follows a rollout.

// Forward statuses (PortForwardInfo.Status).
const (
	ForwardActive       = "active"
	ForwardReconnecting = "reconnecting"
	ForwardLost         = "lost"
)

// forwardBackoff is the wait before each automatic attempt to re-establish a
// lost forward; the last one repeats.
var forwardBackoff = []time.Duration{time.Second, 2 * time.Second, 5 * time.Second, 10 * time.Second, 30 * time.Second}

// forwardDialWait bounds one attempt to (re-)establish a forward.
const forwardDialWait = 30 * time.Second

// PortForwardInfo describes a port-forward.
type PortForwardInfo struct {
	ID        string `json:"id"`
	Context   string `json:"context"`
	Namespace string `json:"namespace"`
	// Pod is the pod forwarded to; for a service, the one it picked (the
	// last one, while lost).
	Pod string `json:"pod"`
	// Service is set when the forward was started on a service.
	Service string        `json:"service,omitempty"`
	Ports   []ForwardPort `json:"ports"`
	// Status is ForwardActive; ForwardReconnecting once it lost its
	// connection while it's re-established (automatically, or an attempt by
	// hand); ForwardLost when it waits for one by hand (reconnect off). It
	// stays in the list until stopped, so the user sees why.
	Status string `json:"status"`
	// Error is why it was lost, then the last failed attempt's error; ""
	// while active.
	Error string `json:"error,omitempty"`
	// Attempts counts the failed attempts since it was lost.
	Attempts int `json:"attempts,omitempty"`
}

// ForwardPort is one forwarded port: local on 127.0.0.1, remote on the
// pod, and for a service the service port it stands for.
type ForwardPort struct {
	Local   uint16 `json:"local"`
	Remote  uint16 `json:"remote"`
	Service uint16 `json:"service,omitempty"`
}

type forward struct {
	info    PortForwardInfo // guarded by Service.mu
	cluster string
	// svc is the service as the forward was started on, for picking a pod
	// again when it can't be read anew.
	svc *unstructured.Unstructured
	// retry asks the supervisor to re-establish it now.
	retry  chan struct{}
	cancel context.CancelFunc

	mu    sync.Mutex
	cur   *source.Forward // the running forward; nil while lost
	ended bool
}

// end stops the forward for good (stopped, app quit).
func (fw *forward) end() {
	fw.mu.Lock()
	fw.ended = true
	if fw.cur != nil {
		fw.cur.Stop()
	}
	fw.mu.Unlock()
	fw.cancel()
}

// running records f as the running forward; false (and f stopped) if the
// forward ended meanwhile.
func (fw *forward) running(f *source.Forward) bool {
	fw.mu.Lock()
	defer fw.mu.Unlock()
	if fw.ended {
		f.Stop()
		return false
	}
	fw.cur = f
	return true
}

// PortForwardStart forwards local ports (on 127.0.0.1) to the pod of a row,
// or for a service, to one of its pods (see servicePod): its ports are then
// service ports. ports are "local:remote" or "remote"/":remote" for a
// random local port.
// It doesn't change cluster state, so it needs no token and works on
// read-only contexts.
func (s *Service) PortForwardStart(paneID, key string, ports []string) (PortForwardInfo, error) {
	if s.opts.Actor == nil {
		return PortForwardInfo{}, errors.New("port-forward is not available")
	}
	r, err := s.row(paneID, key)
	if err != nil {
		return PortForwardInfo{}, err
	}
	if !r.isPod() && !r.isService() {
		return PortForwardInfo{}, fmt.Errorf("port-forward needs a pod or service, not %s", strings.ToLower(r.kind()))
	}
	if len(ports) == 0 {
		return PortForwardInfo{}, errors.New("no ports given")
	}
	norm := make([]string, len(ports))
	for i, p := range ports {
		if !strings.Contains(p, ":") {
			p = ":" + p
		}
		norm[i] = p
	}
	fw := &forward{info: PortForwardInfo{Context: r.context, Namespace: r.namespace(), Pod: r.name(), Status: ForwardActive}, cluster: r.cluster, retry: make(chan struct{}, 1)}
	if r.isService() {
		fw.info.Service = r.name()
		fw.svc = r.item.Object
	}
	ctx, cancel := context.WithTimeout(context.Background(), forwardDialWait)
	defer cancel()
	f, pod, fp, err := s.openForward(ctx, fw.cluster, fw.info.Namespace, fw.info.Pod, fw.svc, norm)
	if err != nil {
		return PortForwardInfo{}, err
	}
	fw.info.Pod, fw.info.Ports, fw.cur = pod, fp, f
	var life context.Context
	life, fw.cancel = context.WithCancel(context.Background())
	s.mu.Lock()
	s.next++
	fw.info.ID = fmt.Sprintf("f%d", s.next)
	s.forwards[fw.info.ID] = fw
	info := fw.info
	s.mu.Unlock()
	go s.superviseForward(life, fw, f)
	s.emitForwards()
	return info, nil
}

// openForward starts a forward to pod, or for svc to the pod it picks (specs
// are then service ports); it returns the pod and the ports forwarded.
func (s *Service) openForward(ctx context.Context, cluster, namespace, pod string, svc *unstructured.Unstructured, specs []string) (*source.Forward, string, []ForwardPort, error) {
	var svcPorts map[uint16]uint16
	if svc != nil {
		var err error
		if pod, specs, svcPorts, err = s.servicePod(cluster, svc, specs); err != nil {
			return nil, "", nil, err
		}
	}
	f, err := s.opts.Actor.PortForward(ctx, cluster, namespace, pod, specs)
	if err != nil {
		return nil, "", nil, err
	}
	ports := make([]ForwardPort, 0, len(f.Ports))
	for _, p := range f.Ports {
		ports = append(ports, ForwardPort{Local: p.Local, Remote: p.Remote, Service: svcPorts[p.Remote]})
	}
	return f, pod, ports, nil
}

// superviseForward watches the running forward f until the forward is
// stopped (ctx), re-establishing it each time it's lost or a retry asks.
func (s *Service) superviseForward(ctx context.Context, fw *forward, f *source.Forward) {
	for {
		var why string
		now := false
		select {
		case <-ctx.Done():
			f.Stop()
			return
		case <-fw.retry: // by hand while active: it may be stuck
			f.Stop()
			<-f.Done
			now = true
		case <-f.Done:
			why = "ended"
			if err := f.Err(); err != nil {
				why = err.Error()
			}
		}
		fw.mu.Lock()
		fw.cur = nil
		fw.mu.Unlock()
		s.updateForward(fw, func(i *PortForwardInfo) {
			i.Status, i.Error, i.Attempts = ForwardReconnecting, why, 0
		})
		if f = s.reestablish(ctx, fw, now); f == nil {
			return
		}
	}
}

// reestablish re-establishes a lost forward on its local ports: after the
// backoff, or right away on a retry (or now); nil once it's stopped.
func (s *Service) reestablish(ctx context.Context, fw *forward, now bool) *source.Forward {
	for attempt := 0; ; attempt++ {
		if !now && !s.awaitAttempt(ctx, fw, attempt) {
			return nil
		}
		now = false
		f, err := s.redial(ctx, fw)
		if ctx.Err() != nil {
			if f != nil {
				f.Stop()
			}
			return nil
		}
		if err != nil {
			s.updateForward(fw, func(i *PortForwardInfo) { i.Error, i.Attempts = err.Error(), i.Attempts+1 })
			continue
		}
		if !fw.running(f) {
			return nil
		}
		return f
	}
}

// awaitAttempt waits for the next attempt: the backoff (reconnect on), else
// (lost) a retry by hand; a retry cuts the backoff short. False once stopped.
func (s *Service) awaitAttempt(ctx context.Context, fw *forward, attempt int) bool {
	var wait <-chan time.Time
	auto := s.Config().Config.PortForward.Reconnects()
	if auto {
		t := time.NewTimer(s.backoff[min(attempt, len(s.backoff)-1)])
		defer t.Stop()
		wait = t.C
	} else {
		s.updateForward(fw, func(i *PortForwardInfo) { i.Status = ForwardLost })
	}
	select {
	case <-ctx.Done():
		return false
	case <-wait:
	case <-fw.retry:
		if !auto {
			s.updateForward(fw, func(i *PortForwardInfo) { i.Status = ForwardReconnecting })
		}
	}
	return true
}

// redial starts the forward again on the local ports it had; a service's
// forward picks its pod anew, from the service as it is now.
func (s *Service) redial(ctx context.Context, fw *forward) (*source.Forward, error) {
	s.mu.Lock()
	info := fw.info
	s.mu.Unlock()
	specs := make([]string, len(info.Ports))
	for i, p := range info.Ports {
		remote := p.Remote
		if fw.svc != nil {
			remote = p.Service
		}
		specs[i] = fmt.Sprintf("%d:%d", p.Local, remote)
	}
	ctx, cancel := context.WithTimeout(ctx, forwardDialWait)
	defer cancel()
	svc := fw.svc
	if svc != nil {
		var err error
		if svc, err = s.currentService(ctx, fw.cluster, info.Namespace, info.Service, svc); err != nil {
			return nil, err
		}
	}
	f, pod, ports, err := s.openForward(ctx, fw.cluster, info.Namespace, info.Pod, svc, specs)
	if err != nil {
		return nil, err
	}
	s.updateForward(fw, func(i *PortForwardInfo) {
		i.Pod, i.Ports, i.Status, i.Error, i.Attempts = pod, ports, ForwardActive, "", 0
	})
	return f, nil
}

// currentService reads the service anew (its selector or ports may have
// changed); without a way to read it, the one the forward started on.
func (s *Service) currentService(ctx context.Context, cluster, namespace, name string, started *unstructured.Unstructured) (*unstructured.Unstructured, error) {
	getter, ok := s.opts.Actor.(relationshipGetter)
	rel, err := s.relator()
	if !ok || err != nil {
		return started, nil
	}
	resource, _, err := rel.ResolveKind(cluster, "v1", "Service")
	if err != nil {
		return started, nil
	}
	return getter.GetObject(ctx, cluster, resource, namespace, name)
}

// updateForward changes a forward's info and tells the frontend.
func (s *Service) updateForward(fw *forward, change func(*PortForwardInfo)) {
	s.mu.Lock()
	change(&fw.info)
	s.mu.Unlock()
	s.emitForwards()
}

// PortForwards lists port-forwards, oldest first.
func (s *Service) PortForwards() []PortForwardInfo {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]PortForwardInfo, 0, len(s.forwards))
	for _, f := range s.forwards {
		out = append(out, f.info)
	}
	slices.SortFunc(out, func(a, b PortForwardInfo) int {
		ai, _ := strconv.Atoi(a.ID[1:])
		bi, _ := strconv.Atoi(b.ID[1:])
		return ai - bi
	})
	return out
}

// PortForwardRetry re-establishes a port-forward now: a lost one without
// waiting for the next automatic attempt, an active one anew (when it
// seems stuck). The outcome arrives as a PortForwardsEvent.
func (s *Service) PortForwardRetry(id string) error {
	s.mu.Lock()
	fw, ok := s.forwards[id]
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("unknown port-forward %s", id)
	}
	select {
	case fw.retry <- struct{}{}:
	default: // one is pending already
	}
	return nil
}

// PortForwardStop stops (and removes) a port-forward.
func (s *Service) PortForwardStop(id string) error {
	s.mu.Lock()
	fw, ok := s.forwards[id]
	delete(s.forwards, id)
	s.mu.Unlock()
	if !ok {
		return fmt.Errorf("unknown port-forward %s", id)
	}
	fw.end()
	s.emitForwards()
	return nil
}

func (s *Service) emitForwards() { s.emit.Emit(PortForwardsEvent, s.PortForwards()) }
