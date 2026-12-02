import { CANVAS_SIZE, MapError } from '../model';
import type { Box } from './dom';

const SCALE = 0.25;
const SIZE = CANVAS_SIZE * SCALE;

/** A coarse (4 px per cell) occupancy bitmap of the 2048 px canvas, used for symbol collision. */
export class Mask {
  readonly data = new Uint8Array(SIZE * SIZE);

  /** Rasterize SVG path data with the canvas, then OR the result into the mask. */
  paint(paths: { d: string; fill?: boolean; strokeWidth?: number }[]): void {
    if (paths.length === 0) return;
    let pixels: Uint8ClampedArray;
    try {
      const canvas = new OffscreenCanvas(SIZE, SIZE);
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('2D canvas unavailable');
      ctx.scale(SCALE, SCALE);
      ctx.fillStyle = '#000';
      ctx.strokeStyle = '#000';
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      for (const { d, fill, strokeWidth } of paths) {
        if (!d) continue;
        const path = new Path2D(d);
        if (fill) ctx.fill(path, 'evenodd');
        if (strokeWidth) {
          ctx.lineWidth = strokeWidth;
          ctx.stroke(path);
        }
      }
      pixels = ctx.getImageData(0, 0, SIZE, SIZE).data;
    } catch (cause) {
      throw new MapError('render-failed', 'Mask rasterization failed', { cause });
    }
    for (let i = 0; i < this.data.length; i++) if (pixels[i * 4 + 3] > 64) this.data[i] = 1;
  }

  addBox(box: Box): void {
    const [x0, y0, x1, y1] = this.cells(box);
    for (let y = y0; y <= y1; y++) this.data.fill(1, y * SIZE + x0, y * SIZE + x1 + 1);
  }

  hitsBox(box: Box): boolean {
    const [x0, y0, x1, y1] = this.cells(box);
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) if (this.data[y * SIZE + x]) return true;
    }
    return false;
  }

  at(x: number, y: number): boolean {
    const cx = Math.floor(x * SCALE);
    const cy = Math.floor(y * SCALE);
    if (cx < 0 || cy < 0 || cx >= SIZE || cy >= SIZE) return true;
    return this.data[cy * SIZE + cx] === 1;
  }

  private cells(box: Box): [number, number, number, number] {
    const clampCell = (v: number) => Math.min(SIZE - 1, Math.max(0, Math.floor(v * SCALE)));
    return [clampCell(box.x0), clampCell(box.y0), clampCell(box.x1), clampCell(box.y1)];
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
