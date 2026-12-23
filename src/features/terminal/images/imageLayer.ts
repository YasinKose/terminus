import type { Terminal } from "@xterm/xterm";
import { GraphicsStream } from "./graphicsStream";
import { ImageStore, type Decode, type StoredImage } from "./imageStore";
import { readTiles, type Tile } from "./placeholders";

export type ImageLayer = {
  /** What the terminal should get instead of `data`. */
  take: (data: string) => string;
  dispose: () => void;
};

/** Draws the images of programs over the cells that stand for them. */
export function createImageLayer(term: Terminal, decode?: Decode): ImageLayer {
  const images = new ImageStore(() => scheduleAll(), decode);
  const stream = new GraphicsStream(
    (command) => images.run(command),
    () => images.clear(),
  );
  /** The pieces in each row of the screen. */
  let rows: Tile[][] = [];
  let canvas: HTMLCanvasElement | null = null;
  let rendering: { dispose: () => void } | null = null;
  let frame = 0;

  // Terminals without images do no work for them.
  const scheduleAll = () => {
    if (images.isEmpty && !rendering) return;
    rendering ??= term.onRender(({ start, end }) => {
      if (update(start, end)) draw();
    });
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      update(0, term.rows - 1);
      draw();
      if (images.isEmpty) stop();
    });
  };

  const stop = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    rendering?.dispose();
    rendering = null;
    canvas?.remove();
    canvas = null;
    rows = [];
  };

  /** Whether there was or is an image in these rows. */
  const update = (start: number, end: number): boolean => {
    let any = false;
    rows.length = term.rows;
    for (let y = start; y <= Math.min(end, term.rows - 1); y += 1) {
      const tiles = readTiles(term.buffer.active, y, term.cols);
      any ||= tiles.length > 0 || (rows[y]?.length ?? 0) > 0;
      rows[y] = tiles;
    }
    return any;
  };

  const draw = () => {
    const screen = term.element?.querySelector<HTMLElement>(".xterm-screen");
    if (!screen) return;
    const ratio = window.devicePixelRatio;
    const width = Math.round(parseFloat(screen.style.width) * ratio);
    const height = Math.round(parseFloat(screen.style.height) * ratio);
    if (!(width > 0 && height > 0)) return;
    if (!canvas) {
      canvas = document.createElement("canvas");
      canvas.setAttribute("aria-hidden", "true");
      // Over the canvas of the text, below links and search marks.
      canvas.style.zIndex = "1";
      canvas.style.pointerEvents = "none";
    }
    if (canvas.parentElement !== screen) screen.append(canvas);
    const context = canvas.getContext("2d");
    if (!context) return;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
      canvas.style.width = screen.style.width;
      canvas.style.height = screen.style.height;
    } else {
      context.clearRect(0, 0, width, height);
    }
    const cell = { width: width / term.cols, height: height / term.rows };
    context.imageSmoothingQuality = "high";
    for (const tiles of groupTiles(rows.flat())) {
      const image = images.get(tiles[0]!.image);
      if (image?.bitmap && image.size) {
        drawTiles(context, tiles, image.bitmap, image.size, cell);
      }
    }
  };

  return {
    take: (data) => stream.take(data),
    dispose() {
      images.clear();
      stop();
    },
  };
}

/** Tiles that show one image at one place, so that it is drawn in one go. */
export function groupTiles(tiles: Tile[]): Tile[][] {
  const groups = new Map<string, Tile[]>();
  for (const tile of tiles) {
    const { image, x, y, column, row } = tile;
    const key = `${image} ${x - column} ${y - row}`;
    const group = groups.get(key);
    if (group) group.push(tile);
    else groups.set(key, [tile]);
  }
  return [...groups.values()];
}

type Size = { width: number; height: number };

function drawTiles(
  context: CanvasRenderingContext2D,
  tiles: Tile[],
  bitmap: ImageBitmap,
  size: NonNullable<StoredImage["size"]>,
  cell: Size,
): void {
  const { x, y, column, row } = tiles[0]!;
  // As large as it fits, in the middle, not stretched.
  const area = {
    width: size.columns * cell.width,
    height: size.rows * cell.height,
  };
  const scale = Math.min(
    area.width / bitmap.width,
    area.height / bitmap.height,
  );
  const width = bitmap.width * scale;
  const height = bitmap.height * scale;
  context.save();
  context.beginPath();
  for (const tile of tiles) {
    const left = Math.round(tile.x * cell.width);
    const top = Math.round(tile.y * cell.height);
    context.rect(
      left,
      top,
      Math.round((tile.x + tile.width) * cell.width) - left,
      Math.round((tile.y + 1) * cell.height) - top,
    );
  }
  context.clip();
  context.drawImage(
    bitmap,
    (x - column) * cell.width + (area.width - width) / 2,
    (y - row) * cell.height + (area.height - height) / 2,
    width,
    height,
  );
  context.restore();
}
