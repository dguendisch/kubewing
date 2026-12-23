package source

import (
	"os"
	"path/filepath"
)

// Shells mark where a command starts and ends in their output (OSC 133, as
// iTerm, Ghostty and others read it): C as it starts, D;<exit code> once it's
// done. The terminal shows durations and exit codes from it. aid, the shell's
// process id, tells a shell from one started inside it. fish (4 on) does it
// by itself.

// bashPS0 and bashPromptCommand are bash's marks, set through its environment:
// no file is needed, and nothing in a container changes. PS0 needs bash 4.4;
// without C the terminal ignores D. The first prompt takes them out of the
// environment again, so the commands run don't inherit them.
const (
	bashPS0           = `\e]133;C;aid=$$\a`
	bashPromptCommand = `printf "\033]133;D;%s;aid=%s\007" "$?" "$$"; export -n PS0 PROMPT_COMMAND`
)

// ContainerShell is the script (for sh -c) that starts a container's or
// node's shell: bash with its marks if there, else sh, without any.
const ContainerShell = "command -v bash >/dev/null 2>&1 || exec sh; export PS0='" + bashPS0 + "' PROMPT_COMMAND='" + bashPromptCommand + "'; exec bash"

// zshenv is read first by a zsh whose $ZDOTDIR is ours: it puts the user's
// back, so their startup files are read as always, and adds the marks. The
// first prompt has no D: nothing ran, and output there breaks prompts drawn
// before the startup files are through (powerlevel10k's instant prompt).
const zshenv = `if [[ -n "${KUBEWING_ZDOTDIR+x}" ]]; then
  export ZDOTDIR="$KUBEWING_ZDOTDIR"
  unset KUBEWING_ZDOTDIR
else
  unset ZDOTDIR
fi
if [[ -o interactive ]]; then
  _kubewing_preexec() {
    _kubewing_ran=1
    builtin printf '\e]133;C;aid=%s\a' "$$"
  }
  _kubewing_precmd() {
    local code=$?
    [[ -n "$_kubewing_ran" ]] || return 0
    _kubewing_ran=
    builtin printf '\e]133;D;%s;aid=%s\a' "$code" "$$"
  }
  typeset -ga preexec_functions precmd_functions
  preexec_functions+=(_kubewing_preexec)
  precmd_functions+=(_kubewing_precmd)
fi
[[ ! -r "${ZDOTDIR:-$HOME}/.zshenv" ]] || source "${ZDOTDIR:-$HOME}/.zshenv"
`

// shellMarks is the environment ("K=V") that makes the local shell mark its
// commands; dir, the shell's own directory, gets the file zsh needs. A shell
// that can't be set up so just has no marks.
func shellMarks(shell, dir string, environ []string) []string {
	switch filepath.Base(shell) {
	case "bash":
		return []string{"PS0=" + bashPS0, "PROMPT_COMMAND=" + bashPromptCommand}
	case "zsh":
		zdotdir := filepath.Join(dir, "zsh")
		if os.Mkdir(zdotdir, 0o700) != nil || os.WriteFile(filepath.Join(zdotdir, ".zshenv"), []byte(zshenv), 0o600) != nil {
			return nil
		}
		env := []string{"ZDOTDIR=" + zdotdir}
		if own := environmentValue(environ, "ZDOTDIR"); own != "" {
			env = append(env, "KUBEWING_ZDOTDIR="+own)
		}
		return env
	}
	return nil
}
