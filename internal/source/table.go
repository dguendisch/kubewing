package source

import (
	"math"
	"time"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/dguendisch/kubewing/internal/humantime"
)

// DateColumn reports columns whose values represent timestamps, not fixed
// durations. CRD printer columns use type date; OpenAPI also allows a string
// with a date or date-time format.
func DateColumn(c metav1.TableColumnDefinition) bool {
	return c.Type == "date" || c.Type == "string" && (c.Format == "date" || c.Format == "date-time")
}

// tableDecoder keeps the definitions across list pages and watch events,
// which may omit headers. Dates are anchored when received, before sharing
// or recording the cells, so new panes and historical views use the same
// timestamp. Kubernetes often sends dates as rounded ages ("40s"); their
// original precision cannot be recovered from the table response.
type tableDecoder struct {
	columns []metav1.TableColumnDefinition
}

func (d *tableDecoder) decode(body []byte, now time.Time) (decoded, error) {
	t, err := decodeTableOrList(body)
	if err != nil {
		return t, err
	}
	if t.columns == nil || len(t.columns) > 0 {
		d.columns = t.columns
	}
	for _, it := range t.items {
		for i, c := range d.columns {
			if !DateColumn(c) || i >= len(it.Cells) {
				continue
			}
			if s, ok := it.Cells[i].(string); ok {
				it.Cells[i] = dateStamp(s, now)
			}
		}
	}
	return t, nil
}

func dateStamp(s string, now time.Time) string {
	for _, layout := range []string{time.RFC3339Nano, time.DateOnly} {
		if t, err := time.Parse(layout, s); err == nil {
			return t.UTC().Format(time.RFC3339Nano)
		}
	}
	if seconds, ok := humantime.Seconds(s); ok && seconds < float64(math.MaxInt64)/float64(time.Second) {
		return now.Truncate(time.Second).Add(-time.Duration(seconds) * time.Second).UTC().Format(time.RFC3339)
	}
	return s // missing/invalid dates keep the server's placeholder
}
