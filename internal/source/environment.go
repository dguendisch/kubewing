package source

import (
	"os/exec"
	"path/filepath"
	"strings"
)

func environmentValue(environ []string, key string) string {
	for i := len(environ) - 1; i >= 0; i-- {
		if value, ok := strings.CutPrefix(environ[i], key+"="); ok {
			return value
		}
	}
	return ""
}

// Resolve the reviewed executable against the launching terminal's PATH,
// without changing the process-wide environment used by other connections.
func credentialExecutable(command string, environ []string) (string, error) {
	if strings.ContainsAny(command, "/\\") {
		return exec.LookPath(command)
	}
	for _, dir := range filepath.SplitList(environmentValue(environ, "PATH")) {
		path := filepath.Join(dir, command)
		absolute, err := filepath.Abs(path)
		if err != nil {
			continue
		}
		if _, err := exec.LookPath(absolute); err == nil {
			// As with exec.LookPath, never implicitly run from a relative PATH.
			if !filepath.IsAbs(path) {
				return "", &exec.Error{Name: command, Err: exec.ErrDot}
			}
			return absolute, nil
		}
	}
	return "", &exec.Error{Name: command, Err: exec.ErrNotFound}
}
