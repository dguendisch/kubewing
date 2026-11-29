// Package nodeexporter describes scalar metrics read from a node-exporter's
// Prometheus text endpoint. Collection and table presentation share these
// definitions; hiding a column never removes its definition.
package nodeexporter

import (
	"fmt"
	"io"
	"maps"
	"math"
	"path"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"
	"k8s.io/apimachinery/pkg/labels"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/dguendisch/kubewing/internal/pipeline"
)

// Config defaults to Gardener's node-exporter DaemonSet. Columns is the
// catalog offered by the column dialog, not the list currently shown.
type Config struct {
	Namespace     string   `json:"namespace,omitempty"`
	LabelSelector string   `json:"labelSelector,omitempty"`
	Port          int      `json:"port,omitempty"`
	Path          string   `json:"path,omitempty"`
	Interval      string   `json:"interval,omitempty"`
	Timeout       string   `json:"timeout,omitempty"`
	Concurrency   int      `json:"concurrency,omitempty"`
	Columns       []Column `json:"columns"`
}

// Column selects exactly one sample per node. Labels are equality matchers;
// multiple matches are ambiguous, never implicitly summed or picked at random.
// Collector is optional; filtering the scrape is possible only when every
// requested column names its collector. Counters are displayed as totals.
type Column struct {
	Name      string              `json:"name"`
	Metric    string              `json:"metric"`
	Labels    map[string]string   `json:"labels,omitempty"`
	Collector string              `json:"collector,omitempty"`
	Type      pipeline.ColumnType `json:"type,omitempty"`
}

// Values are finite samples keyed by column identity. Absence means unknown.
type Values map[string]float64

func DefaultColumns() []Column {
	return []Column{
		{Name: "LOAD1", Metric: "node_load1", Collector: "loadavg", Type: pipeline.TypeNumber},
		{Name: "LOAD5", Metric: "node_load5", Collector: "loadavg", Type: pipeline.TypeNumber},
		{Name: "LOAD15", Metric: "node_load15", Collector: "loadavg", Type: pipeline.TypeNumber},
	}
}

// Defaults fills omitted fields. An explicit empty columns list disables the
// provider's columns; nil uses the load averages.
func (c Config) Defaults() Config {
	if c.Namespace == "" {
		c.Namespace = "kube-system"
	}
	if c.LabelSelector == "" {
		c.LabelSelector = "component=node-exporter,origin=gardener"
	}
	if c.Port == 0 {
		c.Port = 16909
	}
	if c.Path == "" {
		c.Path = "/metrics"
	}
	if c.Interval == "" {
		c.Interval = "30s"
	}
	if c.Timeout == "" {
		c.Timeout = "5s"
	}
	if c.Concurrency == 0 {
		c.Concurrency = 4
	}
	if c.Columns == nil {
		c.Columns = DefaultColumns()
	}
	return c
}

var metricName = regexp.MustCompile(`^[a-zA-Z_:][a-zA-Z0-9_:]*$`)
var labelName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

func (c Config) Validate() error {
	if len(validation.IsDNS1123Label(c.Namespace)) != 0 {
		return fmt.Errorf("namespace: invalid namespace %q", c.Namespace)
	}
	if _, err := labels.Parse(c.LabelSelector); err != nil || c.LabelSelector == "" {
		return fmt.Errorf("labelSelector: invalid selector %q", c.LabelSelector)
	}
	if c.Port < 1 || c.Port > 65535 {
		return fmt.Errorf("port must be 1 … 65535")
	}
	if !strings.HasPrefix(c.Path, "/") || path.Clean(c.Path) != c.Path || strings.ContainsAny(c.Path, "?#%\\") {
		return fmt.Errorf("path must be an absolute HTTP path without query parameters")
	}
	for name, value := range map[string]string{"interval": c.Interval, "timeout": c.Timeout} {
		d, err := time.ParseDuration(value)
		if err != nil || d < time.Second || d > 5*time.Minute {
			return fmt.Errorf("%s must be a duration between 1s and 5m", name)
		}
	}
	if c.Concurrency < 1 || c.Concurrency > 32 {
		return fmt.Errorf("concurrency must be 1 … 32")
	}
	return ValidateColumns(c.Columns)
}

// CloneColumns protects the label maps stored in configuration and views.
func CloneColumns(cols []Column) []Column {
	out := slices.Clone(cols)
	for i := range out {
		out[i].Labels = maps.Clone(out[i].Labels)
	}
	return out
}

func ValidateColumns(cols []Column) error {
	seen := map[string]bool{}
	for _, col := range cols {
		name := strings.ToUpper(col.Name)
		if strings.TrimSpace(name) != name || name == "" || seen[name] {
			return fmt.Errorf("columns: empty or duplicate name %q", col.Name)
		}
		if slices.Contains([]string{"NAME", "NAMESPACE", "AGE", "STATUS", "ROLES", "VERSION", "CPU", "%CPU", "MEM", "%MEM", "PODS", "%PODS"}, name) || strings.HasSuffix(name, " REQ") || strings.HasSuffix(name, " LIM") {
			return fmt.Errorf("columns: name %q is reserved", col.Name)
		}
		seen[name] = true
		if !metricName.MatchString(col.Metric) {
			return fmt.Errorf("columns.%s: invalid metric name %q", col.Name, col.Metric)
		}
		if col.Type != "" && col.Type != pipeline.TypeNumber && col.Type != pipeline.TypeBytes {
			return fmt.Errorf("columns.%s: type must be number or bytes", col.Name)
		}
		if col.Collector != "" && !labelName.MatchString(col.Collector) {
			return fmt.Errorf("columns.%s: invalid collector %q", col.Name, col.Collector)
		}
		for label := range col.Labels {
			if !labelName.MatchString(label) {
				return fmt.Errorf("columns.%s: invalid label %q", col.Name, label)
			}
		}
	}
	return nil
}

// Collectors is the smallest scrape that supplies cols, or nil for an
// unfiltered scrape when a collector wasn't specified.
func Collectors(cols []Column) []string {
	var out []string
	for _, col := range cols {
		if col.Collector == "" {
			return nil
		}
		if !slices.Contains(out, col.Collector) {
			out = append(out, col.Collector)
		}
	}
	slices.Sort(out)
	return out
}

// Decode reads Prometheus text format (requested explicitly by the transport).
// Good columns survive missing, ambiguous or non-finite samples in others.
func Decode(r io.Reader, cols []Column) (Values, error) {
	p := expfmt.NewTextParser(model.LegacyValidation)
	families, err := p.TextToMetricFamilies(r)
	if err != nil {
		return nil, fmt.Errorf("invalid metrics response: %w", err)
	}
	out := Values{}
	var problems []string
	for _, col := range cols {
		family := families[col.Metric]
		n := 0
		value := math.NaN()
		for _, sample := range family.GetMetric() {
			match := true
			for name, want := range col.Labels {
				found := false
				for _, label := range sample.GetLabel() {
					if label.GetName() == name && label.GetValue() == want {
						found = true
						break
					}
				}
				if !found {
					match = false
					break
				}
			}
			if !match {
				continue
			}
			n++
			switch {
			case sample.Gauge != nil:
				value = sample.Gauge.GetValue()
			case sample.Counter != nil:
				value = sample.Counter.GetValue()
			case sample.Untyped != nil:
				value = sample.Untyped.GetValue()
			}
		}
		switch {
		case n == 0:
			problems = append(problems, col.Name+": no sample")
		case n > 1:
			problems = append(problems, col.Name+": multiple samples; specify labels")
		case math.IsNaN(value) || math.IsInf(value, 0):
			problems = append(problems, col.Name+": no finite scalar value")
		default:
			out[strings.ToUpper(col.Name)] = value
		}
	}
	if len(problems) > 0 {
		return out, fmt.Errorf("%s", strings.Join(problems, "; "))
	}
	return out, nil
}
