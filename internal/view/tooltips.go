package view

import (
	"slices"
	"strings"
)

// Server tables expose column names, but not their field paths. Only attach
// these details to explicit operation/error columns; STATUS can mean anything.
func statusColumnTooltip(name string) func(map[string]any) string {
	switch strings.ToLower(strings.ReplaceAll(name, " ", "")) {
	case "lastoperation":
		return statusDetails("lastOperation")
	case "lasterror":
		return statusDetails("lastError", "lastErrors")
	case "lasterrors":
		return statusDetails("lastErrors", "lastError")
	}
	return nil
}

// Custom field columns retain their details regardless of the chosen name.
// A leaf (e.g. state or description) also shows its surrounding status entry.
func statusPathTooltip(path string) func(map[string]any) string {
	for _, field := range []string{"lastOperation", "lastError", "lastErrors"} {
		root := "status." + field
		if path == root || strings.HasPrefix(path, root+".") || strings.HasPrefix(path, root+"[") {
			return statusDetails(field)
		}
	}
	return nil
}

func statusDetails(fields ...string) func(map[string]any) string {
	return func(obj map[string]any) string {
		status, _ := obj["status"].(map[string]any)
		for _, field := range fields {
			order := []string{"taskID", "description", "codes", "lastUpdateTime"}
			if field == "lastOperation" {
				order = []string{"type", "state", "progress", "description", "lastUpdateTime"}
			}
			var entries []any
			switch value := status[field].(type) {
			case map[string]any:
				entries = []any{value}
			case []any:
				entries = value
			}
			var blocks []string
			for _, entry := range entries {
				m, _ := entry.(map[string]any)
				if details := detailFields(m, order); details != "" {
					blocks = append(blocks, details)
				}
			}
			if len(blocks) > 0 {
				return strings.Join(blocks, "\n\n")
			}
		}
		return ""
	}
}

// Familiar fields first, followed by extension fields in stable order.
// Descriptions stay intact, including newlines and embedded JSON or URLs.
func detailFields(entry map[string]any, fields []string) string {
	var extra []string
	for name := range entry {
		if !slices.Contains(fields, name) {
			extra = append(extra, name)
		}
	}
	slices.Sort(extra)
	var lines []string
	for _, name := range append(fields, extra...) {
		if value := format(entry[name], ""); value != "" {
			lines = append(lines, name+": "+value)
		}
	}
	return strings.Join(lines, "\n")
}
