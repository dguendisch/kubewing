package bridge

import (
	"strings"
	"testing"
	"time"
)

// fastBackoff makes reconnect attempts come at once, and ends the
// forwards with the test.
func fastBackoff(t *testing.T, svc *Service) {
	t.Helper()
	svc.backoff = []time.Duration{10 * time.Millisecond}
	t.Cleanup(svc.Shutdown)
}

func reconnects(svc *Service, on bool) {
	svc.mu.Lock()
	svc.cfg.Config.PortForward.Reconnect = &on
	svc.mu.Unlock()
}

func forwardByID(svc *Service, id string) (PortForwardInfo, bool) {
	for _, f := range svc.PortForwards() {
		if f.ID == id {
			return f, true
		}
	}
	return PortForwardInfo{}, false
}

// a forward to a pod that goes away is lost; it keeps trying (the pod
// might come back, a StatefulSet's does) and says why each attempt failed
func TestPortForwardLostPodReconnects(t *testing.T) {
	svc, _ := relSetup(t)
	fastBackoff(t, svc)
	res := openSynced(t, svc, "source: {resource: rel-pods}", 6)
	f, err := svc.PortForwardStart(res.Pane, "rp-web-a", []string{"18080:8080"})
	if err != nil {
		t.Fatal(err)
	}
	if f.Status != ForwardActive {
		t.Fatalf("started: %+v", f)
	}
	deletePod(t, svc, res.Pane, "rp-web-a")
	waitFor(t, func() bool {
		g, _ := forwardByID(svc, f.ID)
		return g.Status == ForwardReconnecting && g.Attempts >= 2 && strings.Contains(g.Error, `pods "web-7d9f-a" not found`)
	})
	g, _ := forwardByID(svc, f.ID)
	if g.Pod != "web-7d9f-a" || len(g.Ports) != 1 || g.Ports[0].Local != 18080 {
		t.Errorf("lost: %+v", g)
	}
	if err := svc.PortForwardStop(f.ID); err != nil {
		t.Fatal(err)
	}
	if l := svc.PortForwards(); len(l) != 0 {
		t.Errorf("stopped, still listed: %+v", l)
	}
}

// a service's forward picks a pod anew: it follows the service to its
// other pod, on the same local port
func TestPortForwardServiceFailsOver(t *testing.T) {
	svc, _ := relSetup(t)
	fastBackoff(t, svc)
	pods := openSynced(t, svc, "source: {resource: rel-pods}", 6)
	res := openSynced(t, svc, "source: {resource: rel-services}", 4)
	f, err := svc.PortForwardStart(res.Pane, "rs-web", []string{"8080:80"})
	if err != nil {
		t.Fatal(err)
	}
	if f.Pod != "web-7d9f-a" {
		t.Fatalf("picked %s", f.Pod)
	}
	deletePod(t, svc, pods.Pane, "rp-web-a")
	waitFor(t, func() bool {
		g, _ := forwardByID(svc, f.ID)
		return g.Status == ForwardActive && g.Pod == "web-7d9f-b"
	})
	g, _ := forwardByID(svc, f.ID)
	if want := (ForwardPort{Local: 8080, Remote: 8080, Service: 80}); len(g.Ports) != 1 || g.Ports[0] != want || g.Error != "" || g.Attempts != 0 {
		t.Errorf("failed over: %+v", g)
	}
}

// reconnect off: a lost forward waits for a retry by hand
func TestPortForwardRetryByHand(t *testing.T) {
	svc, _ := relSetup(t)
	fastBackoff(t, svc)
	reconnects(svc, false)
	pods := openSynced(t, svc, "source: {resource: rel-pods}", 6)
	res := openSynced(t, svc, "source: {resource: rel-services}", 4)
	f, err := svc.PortForwardStart(res.Pane, "rs-web", []string{"8080:80"})
	if err != nil {
		t.Fatal(err)
	}
	deletePod(t, svc, pods.Pane, "rp-web-a")
	waitFor(t, func() bool {
		g, _ := forwardByID(svc, f.ID)
		return g.Status == ForwardLost && g.Error == "lost connection to pod"
	})
	time.Sleep(50 * time.Millisecond) // several backoffs: no attempt of its own
	if g, _ := forwardByID(svc, f.ID); g.Status != ForwardLost || g.Attempts != 0 {
		t.Fatalf("retried on its own: %+v", g)
	}
	if err := svc.PortForwardRetry(f.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		g, _ := forwardByID(svc, f.ID)
		return g.Status == ForwardActive && g.Pod == "web-7d9f-b"
	})
	if err := svc.PortForwardRetry("f99"); err == nil {
		t.Error("retried an unknown forward")
	}
}

// a retry on an active forward (one that seems stuck) starts it anew
func TestPortForwardRetryActive(t *testing.T) {
	svc, _ := relSetup(t)
	fastBackoff(t, svc)
	res := openSynced(t, svc, "source: {resource: rel-pods}", 6)
	f, err := svc.PortForwardStart(res.Pane, "rp-web-a", []string{"8080"})
	if err != nil {
		t.Fatal(err)
	}
	svc.mu.Lock()
	fw := svc.forwards[f.ID]
	svc.mu.Unlock()
	fw.mu.Lock()
	before := fw.cur
	fw.mu.Unlock()
	if err := svc.PortForwardRetry(f.ID); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		fw.mu.Lock()
		defer fw.mu.Unlock()
		return fw.cur != nil && fw.cur != before
	})
	select {
	case <-before.Done:
	default:
		t.Error("the old forward still runs")
	}
	g, _ := forwardByID(svc, f.ID)
	// the random local port it got is kept
	if g.Status != ForwardActive || len(g.Ports) != 1 || g.Ports[0] != f.Ports[0] {
		t.Errorf("anew: %+v, was %+v", g, f)
	}
}

// deletePod deletes a pod of the pane by row key, as ⌘⌫ would.
func deletePod(t *testing.T, svc *Service, pane, key string) {
	t.Helper()
	p, err := svc.Prepare("delete", pane, key)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Delete(p.Token, DeleteOptions{}); err != nil {
		t.Fatal(err)
	}
}
