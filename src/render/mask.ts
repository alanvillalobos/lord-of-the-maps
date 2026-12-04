import { MapError } from '../model';
import type { Box } from './dom';

const SCALE = 0.25;

/**
 * One scratch canvas shared by every mask. A render paints a dozen masks; giving each its own
 * canvas left the browser holding many at once, and under memory pressure getContext can fail.
 */
let scratch: { canvas: OffscreenCanvas; ctx: OffscreenCanvasRenderingContext2D } | null = null;

function scratchContext(w: number, h: number): OffscreenCanvasRenderingContext2D {
  if (!scratch) {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error('2D canvas unavailable');
    scratch = { canvas, ctx };
  }
  const { canvas, ctx } = scratch;
  // Resizing resets the context's state and clears it; at the same size, clear by hand.
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  } else {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, w, h);
  }
  return ctx;
}

/** A coarse (4 px per cell) occupancy bitmap of the canvas, used for symbol collision. */
export class Mask {
  private readonly w: number;
  private readonly h: number;
  readonly data: Uint8Array;

  constructor(width: number, height: number) {
    this.w = Math.ceil(width * SCALE);
    this.h = Math.ceil(height * SCALE);
    this.data = new Uint8Array(this.w * this.h);
  }

  /** Rasterize SVG path data with the canvas, then OR the result into the mask. */
  paint(paths: { d: string; fill?: boolean; strokeWidth?: number }[]): void {
    if (paths.length === 0) return;
    let pixels: Uint8ClampedArray;
    try {
      const ctx = scratchContext(this.w, this.h);
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(SCALE, SCALE);
      ctx.fillStyle = '#000';
      ctx.strokeStyle = '#000';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const { d, fill, strokeWidth } of paths) {
        if (!d) continue;
        const path = new Path2D(d);
        if (fill) ctx.fill(path, 'nonzero');
        if (strokeWidth) {
          ctx.lineWidth = strokeWidth;
          ctx.stroke(path);
        }
      }
      pixels = ctx.getImageData(0, 0, this.w, this.h).data;
    } catch (cause) {
      throw new MapError('render-failed', `Mask rasterization failed: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    for (let i = 0; i < this.data.length; i++) if (pixels[i * 4 + 3] > 64) this.data[i] = 1;
  }

  addBox(box: Box): void {
    const [x0, y0, x1, y1] = this.cells(box);
    for (let y = y0; y <= y1; y++) this.data.fill(1, y * this.w + x0, y * this.w + x1 + 1);
  }

  hitsBox(box: Box): boolean {
    const [x0, y0, x1, y1] = this.cells(box);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) if (this.data[y * this.w + x]) return true;
    }
    return false;
  }

  at(x: number, y: number): boolean {
    const cx = Math.floor(x * SCALE);
    const cy = Math.floor(y * SCALE);
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return true;
    return this.data[cy * this.w + cx] === 1;
  }

  private cells(box: Box): [number, number, number, number] {
    const cx = (v: number) => Math.min(this.w - 1, Math.max(0, Math.floor(v * SCALE)));
    const cy = (v: number) => Math.min(this.h - 1, Math.max(0, Math.floor(v * SCALE)));
    return [cx(box.x0), cy(box.y0), cx(box.x1), cy(box.y1)];
  }
}

/** Spatial hash for minimum-spacing checks between point symbols. */
export class SpacingIndex {
  private readonly cells = new Map<number, { x: number; y: number; r: number }[]>();

  constructor(private readonly cellSize = 64) {}

  /** True if nothing within `spacing` (or the other item's own spacing, whichever is larger). */
  free(x: number, y: number, spacing: number): boolean {
    const reach = Math.ceil(Math.max(spacing, this.cellSize) / this.cellSize);
    const cx = Math.floor(x / this.cellSize);
    const cy = Math.floor(y / this.cellSize);
    for (let j = cy - reach; j <= cy + reach; j++) {
      for (let i = cx - reach; i <= cx + reach; i++) {
        for (const item of this.cells.get(j * 100_000 + i) ?? []) {
          if (Math.hypot(item.x - x, item.y - y) < Math.max(spacing, item.r)) return false;
        }
      }
    }
    return true;
  }

  add(x: number, y: number, spacing: number): void {
    const key = Math.floor(y / this.cellSize) * 100_000 + Math.floor(x / this.cellSize);
    const list = this.cells.get(key) ?? [];
    list.push({ x, y, r: spacing });
    this.cells.set(key, list);
  }
}
