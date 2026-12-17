package credentialexec

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestDiagnosticKeepsBoundedTail(t *testing.T) {
	for _, size := range []int{1, 1000, diagnosticLimit * 2} {
		b := &tailBuffer{}
		input := strings.Repeat("x", diagnosticLimit*3) + "\nPlease run: gcloud auth login\n"
		for start := 0; start < len(input); start += size {
			chunk := input[start:min(start+size, len(input))]
			if n, err := b.Write([]byte(chunk)); n != len(chunk) || err != nil {
				t.Fatalf("write = %d, %v", n, err)
			}
		}
		want := "[earlier plugin output truncated]\n" + input[len(input)-diagnosticLimit:]
		if b.String() != want {
			t.Fatalf("chunk size %d: diagnostics lost their bounded tail", size)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestDiagnosticDoesNotReplaceUnrelatedFailures(t *testing.T) {
	c := &Capture{dir: t.TempDir(), executable: "/kubewing"}
	const diagnostic = "Credential plugin failed\nPlease run: gcloud auth login"
	if err := os.WriteFile(filepath.Join(c.dir, "error"), []byte(diagnostic), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, message := range []string{"connection refused", "x509: certificate has expired", "context canceled", "exec: executable /other failed with exit code 1"} {
		original := errors.New(message)
		rt := c.Wrap(roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, original }), "")
		if _, err := rt.RoundTrip(nil); err != original {
			t.Fatalf("unrelated error %q replaced by %v", message, err)
		}
	}
	for _, status := range []int{http.StatusOK, http.StatusForbidden, http.StatusServiceUnavailable} {
		original := &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader("server response"))}
		rt := c.Wrap(roundTripFunc(func(*http.Request) (*http.Response, error) { return original, nil }), "")
		if res, err := rt.RoundTrip(nil); res != original || err != nil {
			t.Fatalf("HTTP %d replaced: %v, %v", status, res, err)
		}
	}
}

func TestGCloudLoginHoldsPluginAndOffersOnce(t *testing.T) {
	c := &Capture{dir: t.TempDir(), executable: "/kubewing"}
	captures.Lock()
	captures.byConfig[[32]byte{1}] = c
	captures.Unlock()
	t.Cleanup(func() {
		captures.Lock()
		delete(captures.byConfig, [32]byte{1})
		captures.Unlock()
		SetLoginHandler(nil)
	})
	const diagnostic = "Credential plugin failed\nReauthentication failed. Please run:\n\n  $ gcloud auth login"
	if err := os.WriteFile(filepath.Join(c.dir, "error"), []byte(diagnostic), 0o600); err != nil {
		t.Fatal(err)
	}
	offers := make(chan string, 4)
	SetLoginHandler(func(cluster, message string) { offers <- cluster + "|" + message })
	ok := false
	runs := 0
	rt := c.Wrap(roundTripFunc(func(*http.Request) (*http.Response, error) {
		runs++
		if ok {
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(""))}, nil
		}
		return nil, errors.New("exec: executable /kubewing failed with exit code 1")
	}), "ctx")
	expectOffer := func() {
		t.Helper()
		select {
		case got := <-offers:
			if got != "ctx|"+diagnostic {
				t.Fatalf("offer = %q", got)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("login not offered")
		}
	}
	for range 3 {
		if _, err := rt.RoundTrip(nil); err == nil || err.Error() != diagnostic {
			t.Fatalf("err = %v", err)
		}
	}
	if runs != 1 {
		t.Fatalf("plugin ran %d times while waiting for login, want 1", runs)
	}
	expectOffer()
	// The hold expires: the plugin runs again, still failing, but the login isn't offered twice.
	c.mu.Lock()
	c.holdUntil = time.Now().Add(-time.Second)
	c.mu.Unlock()
	if _, err := rt.RoundTrip(nil); err == nil || runs != 2 {
		t.Fatalf("expired hold: runs = %d, err = %v", runs, err)
	}
	// A reconnect or login resumes the plugin, which offers again if it still fails.
	ResumeLogins()
	if _, err := rt.RoundTrip(nil); err == nil || runs != 3 {
		t.Fatalf("resumed: runs = %d, err = %v", runs, err)
	}
	expectOffer()
	ResumeLogins()
	ok = true
	if res, err := rt.RoundTrip(nil); err != nil || res.StatusCode != http.StatusOK || runs != 4 {
		t.Fatalf("logged in: runs = %d, %v, %v", runs, res, err)
	}
	select {
	case got := <-offers:
		t.Fatalf("unexpected offer %q", got)
	default:
	}
}
