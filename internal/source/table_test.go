package source

import (
	"fmt"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestTableDates(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 500_000_000, time.UTC)
	for in, want := range map[string]string{
		"40s":                              "2026-01-01T11:59:20Z",
		"5m30s":                            "2026-01-01T11:54:30Z",
		"2d3h":                             "2025-12-30T09:00:00Z",
		"3y45d":                            "2022-11-18T12:00:00Z",
		"0s":                               "2026-01-01T12:00:00Z",
		"2026-01-01T12:59:20.125+01:00":    "2026-01-01T11:59:20.125Z",
		"2026-01-01":                       "2026-01-01T00:00:00Z",
		"":                                 "",
		"<none>":                           "<none>",
		"<unknown>":                        "<unknown>",
		"<invalid>":                        "<invalid>",
		"not a date":                       "not a date",
		"9999999999999999999999999999999y": "9999999999999999999999999999999y",
	} {
		t.Run(in, func(t *testing.T) {
			if got := dateStamp(in, now); got != want {
				t.Fatalf("dateStamp(%q) = %q, want %q", in, got, want)
			}
		})
	}
}

func TestTableDatesKeepHeadersAndAnchorBeforeCaching(t *testing.T) {
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	const columns = `"columnDefinitions":[{"name":"Started","type":"date"},{"name":"Duration","type":"string"},{"name":"Finished","type":"string","format":"date-time"},{"name":"Scheduled","type":"string","format":"date"}],`
	table := func(headers, cells string) []byte {
		return []byte(fmt.Sprintf(`{"kind":"Table","apiVersion":"meta.k8s.io/v1",%s"rows":[{"cells":%s,"object":{"apiVersion":"test.example/v1","kind":"TestRun","metadata":{"name":"test"}}}]}`, headers, cells))
	}
	var decoder tableDecoder
	first, err := decoder.decode(table(columns, `["40s","40s","2026-01-01T12:59:30.125+01:00","2026-01-01"]`), now)
	if err != nil {
		t.Fatal(err)
	}
	// only type date is an age; formatted strings (often in the future) stay as sent
	want := []any{"2026-01-01T11:59:20Z", "40s", "2026-01-01T12:59:30.125+01:00", "2026-01-01"}
	if got := first.items[0].Cells; !slices.Equal(got, want) {
		t.Fatalf("first cells = %v, want %v", got, want)
	}
	// Subsequent pages/events can leave out headers. Advancing relative text
	// still refers to the same timestamp; cached/recorded rows stay untouched.
	for _, headers := range []string{"", `"columnDefinitions":[],`} {
		next, err := decoder.decode(table(headers, `["50s","50s"]`), now.Add(10*time.Second))
		if err != nil {
			t.Fatal(err)
		}
		if got := next.items[0].Cells; !slices.Equal(got, []any{want[0], "50s"}) {
			t.Fatalf("next cells = %v", got)
		}
	}
	if !slices.Equal(first.items[0].Cells, want) {
		t.Fatal("a later response changed cached cells")
	}
	missing, err := decoder.decode(table("", `[null,"40s","<unknown>"]`), now)
	if err != nil || !slices.Equal(missing.items[0].Cells, []any{nil, "40s", "<unknown>"}) {
		t.Fatalf("missing dates: %+v, %v", missing, err)
	}
	// New headers replace the old types, even at the same column positions.
	changed, err := decoder.decode(table(strings.ReplaceAll(columns, `"type":"date"`, `"type":"string"`), `["40s"]`), now)
	if err != nil || changed.items[0].Cells[0] != "40s" {
		t.Fatalf("new headers: %+v, %v", changed, err)
	}
}
