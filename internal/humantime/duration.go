// Package humantime reads the relative times returned in Kubernetes tables.
package humantime

// Seconds parses a duration as kubectl prints it ("10s", "5m", "2d3h",
// "3y45d"). Bare numbers and other text are not durations.
func Seconds(s string) (float64, bool) {
	if s == "" || s[0] < '0' || s[0] > '9' {
		return 0, false
	}
	units := map[byte]float64{'s': 1, 'm': 60, 'h': 3600, 'd': 86400, 'y': 365 * 86400}
	var total, n float64
	digits := false
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c >= '0' && c <= '9':
			n = n*10 + float64(c-'0')
			digits = true
		case units[c] > 0 && digits:
			total += n * units[c]
			n, digits = 0, false
		default:
			return 0, false
		}
	}
	if digits {
		return 0, false
	}
	return total, true
}
