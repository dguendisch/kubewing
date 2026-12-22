package view

import (
	"fmt"
)

// LogRequest asks for a pane's change log.
type LogRequest struct {
	// Key limits it to one object ("" = the pane's rows).
	Key string `json:"key,omitempty"`
	// Limit is how many entries (the newest) at most.
	Limit int `json:"limit"`
	// Rev is the last answer's: nothing else since, and the answer says only that.
	Rev string `json:"rev,omitempty"`
}

// ChangeLog lists the changes the history keeps of a pane's rows.
type ChangeLog struct {
	Rev string `json:"rev"`
	// Same: nothing changed since the request's Rev; the rest is empty.
	Same bool `json:"same,omitempty"`
	// Total is how many there are, Entries the newest of them, newest first.
	Total   int        `json:"total"`
	Entries []LogEntry `json:"entries"`

	// The rest is always there: the log may be in another window than its
	// table, which sees none of the table's frames.

	// At is the moment the table shows ("" = live), StepAt and StepKey the
	// change it describes there (see StepInfo).
	At      string `json:"at,omitempty"`
	StepAt  string `json:"stepAt,omitempty"`
	StepKey string `json:"stepKey,omitempty"`
	// Recording, KeptFrom and KeptTo are as Status's.
	Recording bool   `json:"recording,omitempty"`
	KeptFrom  string `json:"keptFrom,omitempty"`
	KeptTo    string `json:"keptTo,omitempty"`
}

// LogEntry is one change of one object.
type LogEntry struct {
	At        string `json:"at"`
	Key       string `json:"key"`
	Namespace string `json:"namespace,omitempty"`
	Name      string `json:"name"`
	// What, Changes and Fields are as StepInfo's.
	What    string   `json:"what"`
	Changes []string `json:"changes,omitempty"`
	Fields  int      `json:"fields,omitempty"`
}

const (
	// maxLogChanges bounds the changes listed per entry (Fields has them all).
	maxLogChanges = 5
	maxLogEntries = 10000
)

// ChangeLog returns the pane's change log. Whose changes are in it depends on
// the live rows (and the last state of deleted ones), not on the moment shown: going to an entry's moment
// leaves the list as it is. With nothing recorded it's empty.
func (v *View) ChangeLog(req LogRequest) (ChangeLog, error) {
	if v.opts.History == nil {
		return ChangeLog{}, ErrNoHistory
	}
	out := ChangeLog{Entries: []LogEntry{}, Recording: v.opts.History.Recording()}
	out.KeptFrom, out.KeptTo = v.kept()
	if !v.at.IsZero() {
		out.At = rfc(v.at)
		if v.step != nil {
			out.StepAt, out.StepKey = v.step.At, v.step.Key
		}
	}
	limit := max(1, min(req.Limit, maxLogEntries))
	rev := fmt.Sprintf("%d/%d/%d/%s", v.opts.History.Rev(), v.stagesGen, limit, req.Key)
	if rev == req.Rev {
		out.Rev, out.Same = rev, true
		return out, nil
	}
	live := v.live
	if v.at.IsZero() {
		live = v.entries
	}
	gone := v.matchGone()
	evs, total := v.opts.History.Log(func(k string) bool {
		if req.Key != "" {
			return k == req.Key
		}
		if match, ok := gone[k]; ok {
			return match
		}
		e, ok := live[k]
		return !ok || e.match // not there yet: just added
	}, limit)
	out.Rev, out.Total = rev, total
	for _, ev := range evs {
		le := LogEntry{At: rfc(ev.At), Key: ev.Key, Namespace: ev.Object.GetNamespace(), Name: ev.Object.GetName(), What: "changed"}
		switch {
		case ev.Deleted:
			le.What = "deleted"
		case ev.Added:
			le.What = "added"
		default:
			le.Changes, le.Fields = v.changeTexts(ev.Changes, ev.Before, ev.After, maxLogChanges)
		}
		out.Entries = append(out.Entries, le)
	}
	return out, nil
}
