// Sprite sheet packing for the extra exporter (audit 7.9): one row of frames per move plus animation JSON.
import { blit, createRaster, type Raster } from './raster'

export type SheetLayout = {
  width: number
  height: number
  cell: { w: number; h: number }
  frames: { index: number; x: number; y: number; w: number; h: number }[]
}

export function packRow(frames: Raster[]): { sheet: Raster; layout: SheetLayout } {
  const w = frames[0]?.width ?? 1,
    h = frames[0]?.height ?? 1
  const sheet = createRaster(w * Math.max(1, frames.length), h)
  frames.forEach((f, i) => blit(sheet, f, i * w, 0))
  return {
    sheet,
    layout: {
      width: sheet.width,
      height: sheet.height,
      cell: { w, h },
      frames: frames.map((_, i) => ({ index: i, x: i * w, y: 0, w, h })),
    },
  }
}
