// Package credentialexec preserves failed credential plugins' diagnostics while
// leaving the ExecCredential protocol, caching and rotation to client-go.
package credentialexec

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
)

const helperFlag = "--kubewing-credential-exec"
const helperEnvironment = "KUBEWING_CREDENTIAL_ENVIRONMENT"
const diagnosticLimit = 64 << 10

// RunHelper must run before flag parsing or application startup, including in
// test binaries that exercise real credential plugins. Ordinary launches return.
func RunHelper() {
	if len(os.Args) >= 4 && os.Args[1] == helperFlag {
		os.Exit(run(os.Args[2], os.Args[3:]))
	}
}

func run(path string, args []string) int {
	cmd := exec.Command(args[0], args[1:]...)
	if data, ok := os.LookupEnv(helperEnvironment); ok {
		if err := json.Unmarshal([]byte(data), &cmd.Env); err != nil || cmd.Env == nil {
			fmt.Fprintln(os.Stderr, "invalid credential environment")
			return 1
		}
		// client-go supplies this per invocation; a launch's stale value must
		// never replace it. All other variables come from the launch snapshot.
		cmd.Env = append(cmd.Env, "KUBERNETES_EXEC_INFO="+os.Getenv("KUBERNETES_EXEC_INFO"))
	}
	cmd.Stdin, cmd.Stdout = os.Stdin, os.Stdout
	var diagnostic tailBuffer
	cmd.Stderr = io.MultiWriter(os.Stderr, &diagnostic)
	err := cmd.Run()
	if err == nil {
		// Clear only on success: another request can still be reading the last
		// failure while client-go starts a retry of the same invocation.
		_ = os.Remove(path)
		return 0
	}
	message := fmt.Sprintf("Credential plugin %q failed: %v", filepath.Base(args[0]), err)
	if detail := strings.TrimSpace(diagnostic.String()); detail != "" {
		message += "\n\n" + detail
	}
	// Publish a complete failure atomically. The directory is private to this
	// process and invocation configuration; stdout (credentials) is never saved.
	if f, e := os.CreateTemp(filepath.Dir(path), ".diagnostic-*"); e == nil {
		defer os.Remove(f.Name())
		_, writeErr := f.WriteString(message)
		closeErr := f.Close()
		if writeErr == nil && closeErr == nil {
			_ = os.Rename(f.Name(), path)
		}
	}
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() > 0 {
		return exit.ExitCode()
	}
	return 1
}

// Keep the end, where credential programs usually put recovery instructions,
// while continuing to drain arbitrary amounts of stderr without blocking them.
type tailBuffer struct {
	data      []byte
	truncated bool
}

func (b *tailBuffer) Write(p []byte) (int, error) {
	n := len(p)
	if len(b.data)+n > diagnosticLimit {
		b.truncated = true
		if n >= diagnosticLimit {
			b.data = append(b.data[:0], p[n-diagnosticLimit:]...)
			return n, nil
		}
		drop := len(b.data) + n - diagnosticLimit
		b.data = b.data[:copy(b.data, b.data[drop:])]
	}
	b.data = append(b.data, p...)
	return n, nil
}

func (b *tailBuffer) String() string {
	if b.truncated {
		return "[earlier plugin output truncated]\n" + string(b.data)
	}
	return string(b.data)
}
