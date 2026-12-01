// Shared sizing and colours for the recharts-based charts, so every chart's bars
// are the same thickness as the "Highest risk indicators" bars and the palettes agree.
/** Thickness of a bar (columns: width, horizontal bars: height), in px. */
export const BAR_SIZE = 22;
/** Height of one row in a horizontal bar chart, in px. */
export const ROW_HEIGHT = 34;
/** Extra height for axes / padding around a horizontal chart's rows, in px. */
export const AXIS_PAD = 36;
/** Total height of a horizontal bar chart with `n` rows. */
export const rowsHeight = (n: number) => AXIS_PAD + Math.max(1, n) * ROW_HEIGHT;

export const COLORS = {
  navy: { light: "#013f72", dark: "#5b9bd5" },
  teal: { light: "#00949a", dark: "#2dd4bf" },
  green: { light: "#3f8f1f", dark: "#80d95a" },
  red: { light: "#b91c1c", dark: "#f87171" },
  orange: { light: "#c2410c", dark: "#fb923c" },
  amber: { light: "#b45309", dark: "#f59e0b" },
  gray: { light: "#6b7280", dark: "#9ca3af" },
} as const;

export const SEVERITY_THEME = {
  critical: COLORS.red,
  high: COLORS.orange,
  medium: COLORS.amber,
  low: COLORS.teal,
} as const;
