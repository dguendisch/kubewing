/**
 * The look of a card (a hover card, a pinned card, a status entry's or the
 * connection's details): one place, so they all match and the themes'
 * div[data-hover-card] / .kw-cardhead rules style them alike. Give the card
 * element data-hover-card.
 */
export const card = "flex flex-col overflow-hidden rounded border border-border bg-bg-elev text-small text-fg shadow-dialog outline-none";
/** Its head: title, status and buttons on one line. */
export const cardHead = "kw-cardhead flex shrink-0 items-center gap-3 border-b border-border px-3 py-1";
/** A button in its head. */
export const cardButton = "kw-button shrink-0 text-fg-muted hover:text-fg focus-visible:outline focus-visible:outline-accent";
/** Its scrolling body. */
export const cardBody = "min-h-0 overflow-auto overscroll-contain px-3 py-2";
