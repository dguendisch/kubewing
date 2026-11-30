package source

import (
	"context"
	"errors"
)

// RunShell: local terminals need a PTY, which kubewing has on Unix only.
func RunShell(context.Context, string, []string, []string, ExecStreams) error {
	return errors.New("local terminals are not supported on Windows")
}

func RunGCloudLogin(context.Context, ExecStreams) error {
	return errors.New("interactive gcloud login is not supported on Windows")
}
