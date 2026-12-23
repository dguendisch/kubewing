//go:build !windows

package source

import (
	"context"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"time"
)

var markRE = regexp.MustCompile(`\x1b\]133;([CD])(?:;(\d+))?;aid=\d+\x07`)

// marks runs an interactive shell on input and returns its marks in order
// ("C", "D3") and its output without them.
func marks(t *testing.T, argv, env []string, input string) (string, string) {
	t.Helper()
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Env = env
	cmd.Stdin = strings.NewReader(input)
	out, _ := cmd.CombinedOutput() // the exit code is the last command's
	var got []string
	for _, m := range markRE.FindAllStringSubmatch(string(out), -1) {
		got = append(got, m[1]+m[2])
	}
	return strings.Join(got, " "), markRE.ReplaceAllString(string(out), "")
}

// zsh marks its commands, and still reads the user's startup files, from
// their $ZDOTDIR if they have one, with $? and the environment untouched.
func TestZshMarks(t *testing.T) {
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("no zsh")
	}
	home, own := t.TempDir(), t.TempDir()
	for dir, name := range map[string]string{home: "home", own: "own"} {
		for _, f := range []string{".zshenv", ".zprofile", ".zshrc", ".zlogin"} {
			if err := os.WriteFile(filepath.Join(dir, f), []byte("echo "+name+f+"\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, c := range []struct{ zdotdir, name, want string }{{"", "home", "unset"}, {own, "own", own}} {
		environ := []string{"HOME=" + home, "PATH=/bin:/usr/bin", "TERM=dumb"}
		if c.zdotdir != "" {
			environ = append(environ, "ZDOTDIR="+c.zdotdir)
		}
		env := shellEnv(environ, "/k", shellMarks(zsh, t.TempDir(), environ))
		got, out := marks(t, []string{zsh, "-il"}, env, "true\n\nsh -c 'exit 5'\necho \"code=$? zdotdir=${ZDOTDIR-unset} ours=${KUBEWING_ZDOTDIR-unset}\"\nexit\n")
		if got != "C D0 C D5 C D0 C" {
			t.Errorf("%s: marks %q", c.name, got)
		}
		if !strings.Contains(out, "code=5 zdotdir="+c.want+" ours=unset") {
			t.Errorf("%s: output %q", c.name, out)
		}
		last := -1
		for _, f := range []string{".zshenv", ".zprofile", ".zshrc", ".zlogin"} {
			i := strings.Index(out, c.name+f)
			if i <= last {
				t.Errorf("%s: %s not read in its turn: %q", c.name, f, out)
			}
			last = i
		}
	}
}

// bash marks its commands, in a container's shell script and as the local
// shell; what it runs doesn't inherit how.
func TestBashMarks(t *testing.T) {
	bash, err := exec.LookPath("bash")
	if err != nil {
		t.Skip("no bash")
	}
	if exec.Command(bash, "-c", `[[ ${BASH_VERSINFO[0]}${BASH_VERSINFO[1]} -ge 44 ]]`).Run() != nil {
		t.Skip("bash before 4.4 has no PS0")
	}
	environ := []string{"HOME=" + t.TempDir(), "PATH=" + filepath.Dir(bash) + ":/bin:/usr/bin", "TERM=dumb"}
	for name, c := range map[string]struct{ argv, env []string }{
		"container": {[]string{"sh", "-c", ContainerShell + " -i"}, environ},
		"local":     {[]string{bash, "-il"}, shellEnv(environ, "/k", shellMarks(bash, t.TempDir(), environ))},
	} {
		got, out := marks(t, c.argv, c.env, "true\n\n(exit 4)\necho \"code=$? inherited=$(env | grep -cE '^(PS0|PROMPT_COMMAND)=')\"\nexit\n")
		// D also at the first prompt (the profile's last command) and after an empty line: without a C before, it means nothing
		if _, rest, _ := strings.Cut(got, " "); rest != "C D0 D0 C D4 C D0 C" {
			t.Errorf("%s: marks %q", name, got)
		}
		if !strings.Contains(out, "code=4 inherited=0") {
			t.Errorf("%s: output %q", name, out)
		}
	}
}

// The local shell as a pane starts it, in a PTY: marks around a command typed there.
func TestRunShellMarks(t *testing.T) {
	needPTY(t)
	zsh, err := exec.LookPath("zsh")
	if err != nil {
		t.Skip("no zsh")
	}
	home := t.TempDir()
	if err := os.WriteFile(filepath.Join(home, ".zshrc"), []byte("PS1='ready> '\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(t.Context(), 10*time.Second)
	defer cancel()
	inR, inW := io.Pipe()
	out := &lockedBuf{}
	done := make(chan error, 1)
	go func() {
		done <- RunShell(ctx, filepath.Join(t.TempDir(), "kubeconfig"), []string{"HOME=" + home, "PATH=/bin:/usr/bin", "SHELL=" + zsh}, []string{"A=b"}, ExecStreams{Stdin: inR, Stdout: out})
	}()
	enter := func(s string, prompts int) {
		for strings.Count(out.String(), "ready> ") < prompts && ctx.Err() == nil {
			time.Sleep(10 * time.Millisecond)
		}
		_, _ = io.WriteString(inW, s)
	}
	enter("sh -c 'exit 7'\r", 1)
	enter("exit\r", 2)
	<-done
	var got []string
	for _, m := range markRE.FindAllStringSubmatch(out.String(), -1) {
		got = append(got, m[1]+m[2])
	}
	if strings.Join(got, " ") != "C D7 C" {
		t.Errorf("marks %q in %q", got, out.String())
	}
}

// A container without bash gets sh, and other shells nothing.
func TestNoMarks(t *testing.T) {
	bin := t.TempDir()
	if err := os.Symlink("/bin/sh", filepath.Join(bin, "sh")); err != nil {
		t.Fatal(err)
	}
	got, out := marks(t, []string{"/bin/sh", "-c", ContainerShell}, []string{"PATH=" + bin}, "echo here ps0=${PS0-unset}\n")
	if got != "" || !strings.Contains(out, "here ps0=unset") {
		t.Errorf("sh: marks %q, output %q", got, out)
	}
	if env := shellMarks("/opt/homebrew/bin/fish", t.TempDir(), nil); env != nil {
		t.Errorf("fish: %q", env)
	}
}
