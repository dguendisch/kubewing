package view

import (
	"slices"
	"strings"
)

// Condition columns are named references, like server and metric columns,
// so a saved column also works on clusters where its type is currently absent.
// The prefix keeps conditions, constraints and server columns distinct.
type conditionColumn struct {
	group string
	typ   string
}

var conditionGroups = []string{"conditions", "constraints"}

func (v *View) hasConditionColumns() bool {
	return v.opts.Group == "core.gardener.cloud" && (v.opts.Kind == "Shoot" || v.opts.Kind == "Seed")
}

func conditionPrefix(group string) string {
	if group == "constraints" {
		return "CONSTRAINT: "
	}
	return "CONDITION: "
}

func (v *View) namedConditionColumn(name string) (colSpec, bool) {
	if v.hasConditionColumns() {
		for _, group := range conditionGroups {
			prefix := conditionPrefix(group)
			if len(name) > len(prefix) && strings.EqualFold(name[:len(prefix)], prefix) {
				return newConditionColumn(group, name[len(prefix):]), true
			}
		}
	}
	return colSpec{}, false
}

func newConditionColumn(group, typ string) colSpec {
	return colSpec{info: ColumnInfo{Name: conditionPrefix(group) + typ}, cellIndex: -1, condition: &conditionColumn{group: group, typ: typ}}
}

func (c colSpec) conditionGroup() string {
	if c.condition != nil {
		return c.condition.group
	}
	return ""
}

func statusConditions(obj map[string]any, group string) []any {
	status, _ := obj["status"].(map[string]any)
	items, _ := status[group].([]any)
	return items
}

func (c *conditionColumn) value(obj map[string]any) string {
	for _, item := range statusConditions(obj, c.group) {
		condition, _ := item.(map[string]any)
		if condition["type"] == c.typ {
			status, _ := condition["status"].(string)
			return status
		}
	}
	return ""
}

// Discover the union across loaded objects, including rows hidden by filters.
// Sorting makes the dialog independent of map iteration and array order.
func (v *View) conditionColumns() []colSpec {
	if !v.hasConditionColumns() {
		return nil
	}
	var out []colSpec
	for _, group := range conditionGroups {
		types := map[string]bool{}
		for _, e := range v.entries {
			if !e.deletedAt.IsZero() {
				continue
			}
			for _, item := range statusConditions(e.item.Object.Object, group) {
				condition, _ := item.(map[string]any)
				if typ, _ := condition["type"].(string); typ != "" {
					types[typ] = true
				}
			}
		}
		names := make([]string, 0, len(types))
		for typ := range types {
			names = append(names, typ)
		}
		slices.Sort(names)
		for _, typ := range names {
			out = append(out, newConditionColumn(group, typ))
		}
	}
	return out
}
