import { MAX_PAYLOAD_CHARS } from "./graphicsStream";

/** Four bytes a pixel, so this is 32 MB for each terminal. */
export const MAX_PIXELS = 8 * 1024 * 1024;

/** Very small ones take memory too. */
const MIN_PIXELS = 4096;
/** So do the parts of an image, whatever their length. */
const PART_CHARS = 64;

export type StoredImage = {
  /** Until it is decoded. */
  png: Uint8Array<ArrayBuffer> | null;
  /** Null while it is being decoded. */
  bitmap: ImageBitmap | null;
  /** What it counts for {@link MAX_PIXELS}. */
  pixels: number;
  /** How many cells it covers; null until a program placed it. */
  size: { columns: number; rows: number } | null;
};

type Options = Record<string, string>;
export type Decode = (png: Uint8Array<ArrayBuffer>) => Promise<ImageBitmap>;

const decodePng: Decode = (png) =>
  createImageBitmap(new Blob([png], { type: "image/png" }));

/**
 * The images a program sent, by number. Only PNG inside the text itself: the
 * protocol can also name files, and output must not open those.
 */
export class ImageStore {
  private readonly images = new Map<number, StoredImage>();
  /** An image that comes in more than one command. */
  private partial: { options: Options; parts: string[]; chars: number } | null =
    null;
  private reading = false;

  constructor(
    private readonly onChange: () => void,
    private readonly decode: Decode = decodePng,
  ) {}

  get(id: number): StoredImage | undefined {
    return this.images.get(id);
  }

  get isEmpty(): boolean {
    return this.images.size === 0;
  }

  /** `command` is what stands between `ESC _ G` and its end. */
  run(command: string): void {
    const split = command.indexOf(";");
    const control = split < 0 ? command : command.slice(0, split);
    const payload = split < 0 ? "" : command.slice(split + 1);
    const options: Options = Object.fromEntries(
      control.split(",").map((pair) => {
        const at = pair.indexOf("=");
        return [pair.slice(0, at), pair.slice(at + 1)];
      }),
    );
    // Only `m`, and maybe `q`, stand in what follows the first part.
    if (this.partial && options.a === undefined && options.i === undefined) {
      this.partial.chars += payload.length + PART_CHARS;
      if (this.partial.chars > MAX_PAYLOAD_CHARS) this.partial.parts = [];
      else if (payload) this.partial.parts.push(payload);
    } else {
      this.partial = { options, parts: [payload], chars: payload.length };
    }
    if (options.m === "1") return;
    const whole = this.partial;
    this.partial = null;
    this.runWhole(whole.options, whole.parts);
  }

  clear(): void {
    this.partial = null;
    if (this.isEmpty) return;
    for (const id of [...this.images.keys()]) this.remove(id);
    this.onChange();
  }

  private runWhole(options: Options, parts: string[]): void {
    const id = Number(options.i);
    if (!Number.isInteger(id) || id <= 0) return;
    switch (options.a ?? "t") {
      case "T":
      case "t":
        this.store(id, options, parts);
        break;
      case "p":
        this.place(id, options);
        break;
      case "d":
        if (options.d !== "i" && options.d !== "I") return;
        if (options.d === "I") this.remove(id);
        else this.place(id, null);
        break;
      default:
        return;
    }
    this.onChange();
  }

  private place(id: number, options: Options | null): void {
    const image = this.images.get(id);
    if (image) image.size = options && sizeOf(options);
  }

  private store(id: number, options: Options, parts: string[]): void {
    this.remove(id);
    if (options.f !== "100" || (options.t ?? "d") !== "d") return;
    const png = decodeBase64(parts);
    const pixels = png ? pngPixels(png) : 0;
    if (!png || pixels === 0 || pixels > MAX_PIXELS) return;
    const image: StoredImage = {
      png,
      bitmap: null,
      pixels: Math.max(pixels, png.length / 4, MIN_PIXELS),
      size: options.a === "T" ? sizeOf(options) : null,
    };
    this.images.set(id, image);
    this.makeRoom();
    void this.readAll();
  }

  /** One at a time, so that only as much is in memory as is kept. */
  private async readAll(): Promise<void> {
    if (this.reading) return;
    this.reading = true;
    try {
      for (;;) {
        const next = [...this.images].find(([, { png }]) => png);
        if (!next) return;
        await this.read(...next);
      }
    } finally {
      this.reading = false;
    }
  }

  private async read(id: number, image: StoredImage): Promise<void> {
    // It can have been replaced or removed in the meantime.
    const current = () => this.images.get(id) === image;
    if (!image.png) return;
    try {
      const bitmap = await this.decode(image.png);
      if (!current()) {
        bitmap.close();
        return;
      }
      image.bitmap = bitmap;
      image.png = null;
    } catch (error) {
      console.warn("could not read an image from a terminal", error);
      if (!current()) return;
      this.images.delete(id);
    }
    this.onChange();
  }

  /** The oldest ones go first. */
  private makeRoom(): void {
    let pixels = 0;
    for (const image of this.images.values()) pixels += image.pixels;
    for (const [id, image] of this.images) {
      if (pixels <= MAX_PIXELS) return;
      pixels -= image.pixels;
      this.remove(id);
    }
  }

  private remove(id: number): void {
    const image = this.images.get(id);
    if (!image) return;
    image.bitmap?.close();
    image.png = null;
    this.images.delete(id);
  }
}

/** Only images that stand in the text are drawn. */
function sizeOf(options: Options): StoredImage["size"] {
  const columns = Number(options.c);
  const rows = Number(options.r);
  return options.U === "1" && columns > 0 && rows > 0
    ? { columns, rows }
    : null;
}

function decodeBase64(parts: string[]): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(parts.join(""));
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  } catch {
    // Not base64, so there is no image in it.
    return null;
  }
}

/** Read before decoding: a small file can say that it is a huge image. */
function pngPixels(bytes: Uint8Array<ArrayBuffer>): number {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 24 || signature.some((byte, at) => bytes[at] !== byte)) {
    return 0;
  }
  const header = new DataView(bytes.buffer);
  return header.getUint32(16) * header.getUint32(20);
}
