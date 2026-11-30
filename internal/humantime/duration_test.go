package humantime

import "testing"

func TestSeconds(t *testing.T) {
	for in, want := range map[string]float64{"10s": 10, "5m": 300, "2d3h": 2*86400 + 3*3600, "3y45d": 3*365*86400 + 45*86400, "0s": 0} {
		if got, ok := Seconds(in); !ok || got != want {
			t.Errorf("Seconds(%q) = %v, %v; want %v", in, got, ok, want)
		}
	}
	for _, in := range []string{"", "<unknown>", "5", "m5", "5x", "Running", "1/1", "10.0.0.1", "5m3", "-5m", "5 m"} {
		if _, ok := Seconds(in); ok {
			t.Errorf("Seconds(%q) parsed", in)
		}
	}
}
