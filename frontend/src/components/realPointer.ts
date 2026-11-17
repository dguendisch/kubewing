import { useRef } from "react";

// Hover-follows-mouse lists must ignore mousemoves without real pointer movement:
// WebKit fires a synthetic mousemove when content scrolls under a resting pointer
// (e.g. arrow-up wrapping to the last item scrolls the list), which would steal the
// keyboard selection back to whatever item now sits under the mouse.
// The returned predicate is true only when the pointer moved since the last event;
// the first sighting just records the position.
export function useRealPointerMove(): (e: React.MouseEvent) => boolean {
  const last = useRef<{ x: number; y: number } | null>(null);
  return (e) => {
    const p = last.current;
    last.current = { x: e.clientX, y: e.clientY };
    return !!p && (p.x !== e.clientX || p.y !== e.clientY);
  };
}
