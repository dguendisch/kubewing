package credentialexec

import (
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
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
		rt := c.Wrap(roundTripFunc(func(*http.Request) (*http.Response, error) { return nil, original }))
		if _, err := rt.RoundTrip(nil); err != original {
			t.Fatalf("unrelated error %q replaced by %v", message, err)
		}
	}
	for _, status := range []int{http.StatusOK, http.StatusForbidden, http.StatusServiceUnavailable} {
		original := &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader("server response"))}
		rt := c.Wrap(roundTripFunc(func(*http.Request) (*http.Response, error) { return original, nil }))
		if res, err := rt.RoundTrip(nil); res != original || err != nil {
			t.Fatalf("HTTP %d replaced: %v, %v", status, res, err)
		}
	}
}
