/** The visible hover card gets Escape and copy before the table or native menu does. */
export const tooltipKeys: { current?: {
  dismiss(): void;
  interacting(): boolean;
  copy(): void;
} } = {};
