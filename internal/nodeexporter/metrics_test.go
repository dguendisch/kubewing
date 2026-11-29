package nodeexporter

import (
	"reflect"
	"strings"
	"testing"
)

func TestDecode(t *testing.T) {
	cols := append(DefaultColumns(), Column{Name: "FREE", Metric: "node_filesystem_avail_bytes", Labels: map[string]string{"mountpoint": "/"}})
	body := `# HELP node_load1 1m load average.
# TYPE node_load1 gauge
node_load1 7.97
node_load5 8.92
node_load15 9.37
# TYPE node_filesystem_avail_bytes gauge
node_filesystem_avail_bytes{device="/dev/sda1",mountpoint="/"} 1.073741824e+09
node_filesystem_avail_bytes{device="tmpfs",mountpoint="/run"} 100
`
	values, err := Decode(strings.NewReader(body), cols)
	if err != nil {
		t.Fatal(err)
	}
	if want := (Values{"LOAD1": 7.97, "LOAD5": 8.92, "LOAD15": 9.37, "FREE": 1 << 30}); !reflect.DeepEqual(values, want) {
		t.Fatalf("values = %v", values)
	}
}

func TestDecodeMissingAmbiguousAndNonFinite(t *testing.T) {
	for _, tc := range []struct{ name, body, problem string }{
		{"missing", "other 1\n", "no sample"},
		{"ambiguous", "metric{device=\"a\"} 1\nmetric{device=\"b\"} 2\n", "multiple samples"},
		{"nan", "metric NaN\n", "no finite scalar"},
		{"infinity", "metric +Inf\n", "no finite scalar"},
		{"histogram", "# TYPE metric histogram\nmetric_bucket{le=\"+Inf\"} 1\nmetric_sum 1\nmetric_count 1\n", "no finite scalar"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			values, err := Decode(strings.NewReader(tc.body+"node_load1 0\n"), []Column{{Name: "BAD", Metric: "metric"}, {Name: "GOOD", Metric: "node_load1"}})
			if err == nil || !strings.Contains(err.Error(), tc.problem) {
				t.Fatalf("error = %v", err)
			}
			if !reflect.DeepEqual(values, Values{"GOOD": 0}) {
				t.Fatalf("values = %v", values)
			}
		})
	}
	if _, err := Decode(strings.NewReader("<html>not metrics</html>"), DefaultColumns()); err == nil {
		t.Fatal("accepted non-metrics response")
	}
}

func TestDecodeLabelEscapingAndCounter(t *testing.T) {
	cols := []Column{{Name: "COUNT", Metric: "total", Labels: map[string]string{"path": "a\"b\nc\\d"}}}
	body := "# TYPE total counter\ntotal{path=\"a\\\"b\\nc\\\\d\"} 123\n"
	values, err := Decode(strings.NewReader(body), cols)
	if err != nil || values["COUNT"] != 123 {
		t.Fatalf("%v, %v", values, err)
	}
}

func TestConfigAndCollectors(t *testing.T) {
	cfg := (Config{}).Defaults()
	if err := cfg.Validate(); err != nil {
		t.Fatal(err)
	}
	if got := Collectors(cfg.Columns); !reflect.DeepEqual(got, []string{"loadavg"}) {
		t.Fatalf("collectors = %v", got)
	}
	if got := Collectors(append(cfg.Columns, Column{Metric: "other"})); got != nil {
		t.Fatalf("unknown collector = %v", got)
	}
	if len((Config{Columns: []Column{}}).Defaults().Columns) != 0 {
		t.Fatal("empty columns did not disable defaults")
	}
	for _, edit := range []func(*Config){
		func(c *Config) { c.LabelSelector = "a===(" },
		func(c *Config) { c.Path = "/../metrics" },
		func(c *Config) { c.Path = "/metrics?x=y" },
		func(c *Config) { c.Interval = "0s" },
		func(c *Config) { c.Concurrency = 100 },
		func(c *Config) { c.Columns = []Column{{Name: "CPU", Metric: "node_load1"}} },
		func(c *Config) { c.Columns = append(c.Columns, c.Columns[0]) },
		func(c *Config) { c.Columns = []Column{{Name: "X", Metric: "bad{query}"}} },
	} {
		c := (Config{}).Defaults()
		edit(&c)
		if c.Validate() == nil {
			t.Fatalf("accepted %+v", c)
		}
	}
}
