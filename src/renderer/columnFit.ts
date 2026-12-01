/**
 * Column auto-fit: clicking the divider between two columns sizes the column
 * so its widest cell (and its header) is shown in full.
 */

let surface: CanvasRenderingContext2D | null | undefined;

function measurer(): CanvasRenderingContext2D | null {
  if (surface === undefined) {
    surface = document.createElement('canvas').getContext('2d');
  }
  return surface;
}

/** Width `text` needs in the same font as `sample`. */
export function textWidth(text: string, sample: Element): number {
  const context = measurer();
  if (!context) return text.length * 7;
  const style = window.getComputedStyle(sample);
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  const spacing = Number.parseFloat(style.letterSpacing) || 0;
  return context.measureText(text).width + spacing * text.length;
}

interface FitOptions {
  /** Pixels the column needs besides its text: padding, icons, bars. */
  chrome?: number;
  min?: number;
  max?: number;
}

function label(node: Element | null): string {
  return (node?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

/** The width the column needs for its widest cell and its header text. */
export function fitWidth(header: Element | null, cells: ArrayLike<Element>, options: FitOptions = {}): number {
  const { chrome = 0, min = 60, max = 900 } = options;
  let widest = 0;
  const headerText = label(header);
  if (headerText && header) widest = textWidth(headerText, header);
  for (const cell of Array.from(cells)) {
    const text = label(cell);
    if (!text) continue;
    widest = Math.max(widest, textWidth(text, cell));
  }
  return Math.round(Math.min(max, Math.max(min, widest + chrome)));
}
