import { Unicode11Addon } from "@xterm/addon-unicode11";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GraphicsStream, MAX_PAYLOAD_CHARS } from "./graphicsStream";
import { createImageLayer, groupTiles } from "./imageLayer";
import { ImageStore, MAX_PIXELS } from "./imageStore";
import { PLACEHOLDER as P, readTiles } from "./placeholders";

/** The marks for 0, 1 and 2. */
const [M0, M1, M2] = ["\u0305", "\u030d", "\u030e"];

function pngOf(width: number, height: number): string {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = new DataView(bytes.buffer);
  header.setUint32(16, width);
  header.setUint32(20, height);
  return btoa(String.fromCharCode(...bytes));
}

describe("what programs write", () => {
  const run = (parts: string[]) => {
    const commands: string[] = [];
    const stream = new GraphicsStream(
      (command) => commands.push(command),
      () => commands.push("reset"),
    );
    return { commands, text: parts.map((part) => stream.take(part)) };
  };

  it("goes on as it is, with the commands picked out of it", () => {
    const text = `a\x1b[1mb\x1b_Ga=T,i=1;QUJD\x1b\\c\x1b_Ga=d\x1b\\\x1b_Xno\x1b\\`;
    expect(run([text])).toEqual({
      commands: ["a=T,i=1;QUJD", "a=d"],
      text: [text],
    });
  });

  it("keeps resets and commands in their order", () => {
    const text = `\x1b_Ga=1\x1b\\a\x1bc\x1b_Ga=2\x1b\\`;
    const commands = ["a=1", "reset", "a=2"];
    expect(run([text])).toEqual({ commands, text: [text] });
    expect(run([...text]).commands).toEqual(commands);
  });

  it("can be cut anywhere", () => {
    const text = `x\x1b\x1b_Ga=T;QUJD\x1b\\y\x1b_Gcut\x1b[0m\x1b_Ga=d\x1b\\`;
    for (let at = 0; at <= text.length; at += 1) {
      const parts = [text.slice(0, at), "", text.slice(at)];
      expect(run(parts)).toEqual({ commands: ["a=T;QUJD", "a=d"], text: parts });
    }
    expect(run([...text]).commands).toEqual(["a=T;QUJD", "a=d"]);
  });

  it("keeps the letters of images from being drawn", () => {
    expect(run([`a${P}${M0}${M1}${P}\x1b[0m${P}b`]).text).toEqual([
      `a\x1b[8m${P}${M0}${M1}${P}\x1b[28m\x1b[0m\x1b[8m${P}\x1b[28mb`,
    ]);
    // Nothing comes between a letter and its marks.
    expect(run([`${P}`, `${M0}${M1}`, `${P}`, "", "b", "c"]).text).toEqual([
      `\x1b[8m${P}`,
      `${M0}${M1}`,
      P,
      "",
      "\x1b[28mb",
      "c",
    ]);
  });
});

describe("the letters that stand for an image", () => {
  let term: Terminal;
  const write = (text: string) => {
    const stream = new GraphicsStream(vi.fn(), vi.fn());
    return new Promise<void>((done) => term.write(stream.take(text), done));
  };
  const tiles = (y = 0) => readTiles(term.buffer.active, y, term.cols);
  beforeEach(() => {
    term = new Terminal({ cols: 12, rows: 4, allowProposedApi: true });
    term.loadAddon(new Unicode11Addon());
    term.unicode.activeVersion = "11";
  });
  afterEach(() => term.dispose());

  it("say which part of which image they are", async () => {
    // As Claude Code writes them.
    await write(
      `ab\x1b[38;2;13;76;227m${P}${M0}${M0}${P}${M0}${M1}${P}${M0}${M2}` +
        `\r\x1b[2C\x1b[1B${P}${M1}${M0}${P}${M1}${M1}\x1b[39mc`,
    );
    const image = 871651;
    expect(tiles()).toEqual([
      { image, x: 2, y: 0, width: 3, column: 0, row: 0 },
    ]);
    expect(tiles(1)).toEqual([
      { image, x: 2, y: 1, width: 2, column: 0, row: 1 },
    ]);
    expect(tiles(2)).toEqual([]);
    expect(groupTiles([...tiles(), ...tiles(1)])).toHaveLength(1);
  });

  it("go on from the left without marks, and part where they do not", async () => {
    await write(
      `\x1b[38;5;7m${P}${M1}${P}${P}\x1b[38;5;8m${P}${P}${M0}${M0}` +
        `${P}${M0}${M2}${M1}`,
    );
    expect(tiles()).toEqual([
      { image: 7, x: 0, y: 0, width: 3, column: 0, row: 1 },
      { image: 8, x: 3, y: 0, width: 1, column: 0, row: 0 },
      { image: 8, x: 4, y: 0, width: 1, column: 0, row: 0 },
      { image: 0x1000008, x: 5, y: 0, width: 1, column: 2, row: 0 },
    ]);
  });

  it("are of another image when they begin again", async () => {
    await write(
      `\x1b[38;5;42m${P}${M0}${M0}${M1}${P}${P}${M0}${M0}${P}${P}${M1}`,
    );
    expect(tiles()).toEqual([
      { image: 0x100002a, x: 0, y: 0, width: 2, column: 0, row: 0 },
      { image: 42, x: 2, y: 0, width: 2, column: 0, row: 0 },
      { image: 42, x: 4, y: 0, width: 1, column: 0, row: 1 },
    ]);
  });
});

describe("the images of a terminal", () => {
  const settle = () => new Promise((done) => setTimeout(done));
  const setup = () => {
    const closed: string[] = [];
    const decode = vi.fn(async (png: Uint8Array<ArrayBuffer>) => {
      const header = new DataView(png.buffer);
      const [width, height] = [header.getUint32(16), header.getUint32(20)];
      const close = () => closed.push(`${width}x${height}`);
      return { width, height, close } as ImageBitmap;
    });
    return { closed, decode, store: new ImageStore(() => undefined, decode) };
  };

  it("come whole or in parts, and go when told", async () => {
    const { store, closed } = setup();
    const png = pngOf(320, 200);
    store.run(`a=T,U=1,q=2,f=100,i=5,c=27,r=8,p=1;${png}`);
    store.run(`a=t,f=100,i=6,m=1;${png.slice(0, 12)}`);
    store.run(`m=1;${png.slice(12, 20)}`);
    expect(store.get(6)).toBeUndefined();
    store.run(`m=0;${png.slice(20)}`);
    store.run("a=p,U=1,i=6,c=3,r=2");
    await settle();
    expect(store.get(5)).toMatchObject({
      bitmap: { width: 320, height: 200 },
      size: { columns: 27, rows: 8 },
    });
    expect(store.get(6)?.size).toEqual({ columns: 3, rows: 2 });
    store.run("a=d,d=i,i=6");
    expect(store.get(6)).toMatchObject({ size: null });
    store.run("a=d,d=I,i=5,q=2");
    expect(store.get(5)).toBeUndefined();
    store.clear();
    expect(store.isEmpty).toBe(true);
    expect(closed).toHaveLength(2);
  });

  it("are never read from files, and never larger than allowed", async () => {
    const { store, decode } = setup();
    const file = btoa("/etc/passwd");
    store.run(`a=T,U=1,f=100,t=f,i=1,c=1,r=1;${file}`);
    store.run(`a=T,U=1,f=100,i=2,c=1,r=1;${pngOf(60_000, 60_000)}`);
    store.run(`a=T,U=1,f=100,i=3,c=1,r=1;${file}`);
    store.run("a=T,U=1,f=100,i=4,c=1,r=1;%%%");
    store.run(`a=T,U=1,f=100,i=x,c=1,r=1;${pngOf(1, 1)}`);
    store.run("a=q,i=31,s=1,v=1,t=d,f=24;AAAA");
    expect(store.isEmpty).toBe(true);
    expect(decode).not.toHaveBeenCalled();
  });

  it("give way to newer ones", async () => {
    const { store, closed } = setup();
    const half = MAX_PIXELS / 2 / 1024;
    for (const id of [1, 2, 3]) {
      store.run(`a=t,f=100,i=${id};${pngOf(half, 1024)}`);
      await settle();
    }
    expect([1, 2, 3].map((id) => store.get(id) !== undefined)).toEqual([
      false,
      true,
      true,
    ]);
    expect(closed).toHaveLength(1);
    // Replaced before it was read.
    store.run(`a=t,f=100,i=9;${pngOf(5, 5)}`);
    store.run(`a=t,f=100,i=9;${pngOf(6, 6)}`);
    await settle();
    expect(store.get(9)?.bitmap?.width).toBe(6);
    expect(closed).toContain("5x5");
  });

  it("take no more memory than allowed while they come in", async () => {
    const { store, decode } = setup();
    let go: () => void = () => undefined;
    const first = new Promise<void>((resolve) => (go = resolve));
    const read = decode.getMockImplementation()!;
    decode.mockImplementationOnce((png) => first.then(() => read(png)));
    for (let count = 0; count < 5000; count += 1) {
      store.run(`a=t,f=100,i=${1 + (count % 3)};${pngOf(1 + (count % 7), 1)}`);
    }
    expect(decode).toHaveBeenCalledOnce();
    go();
    await settle();
    expect(decode).toHaveBeenCalledTimes(4);
    for (const id of [1, 2, 3]) expect(store.get(id)?.bitmap).not.toBeNull();

    for (let id = 1; id <= 5000; id += 1) {
      store.run(`a=t,f=100,i=${id};${pngOf(1, 1)}`);
    }
    expect(store.get(1)).toBeUndefined();
    expect(store.get(5000)).toBeDefined();
    store.clear();
    await settle();
    expect(decode).toHaveBeenCalledTimes(5);

    const part = "A".repeat(MAX_PAYLOAD_CHARS / 2);
    store.run(`a=t,f=100,i=1,m=1;${pngOf(1, 1)}`);
    for (let count = 0; count < 3; count += 1) store.run(`m=1;${part}`);
    store.run("m=0;");
    expect(store.get(1)).toBeUndefined();
  });
});

describe("the layer over the text", () => {
  it("draws an image once its letters are on the screen", async () => {
    const calls: [string, ...unknown[]][] = [];
    const context = new Proxy({} as Record<string, unknown>, {
      get: (_, name) =>
        (...values: unknown[]) =>
          calls.push([String(name), ...values]),
      set: () => true,
    });
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
      context as unknown as never,
    );
    const term = new Terminal({ cols: 10, rows: 4, allowProposedApi: true });
    const screen = document.createElement("div");
    screen.className = "xterm-screen";
    screen.style.width = "100px";
    screen.style.height = "80px";
    const element = document.createElement("div");
    element.append(screen);
    vi.spyOn(term, "element", "get").mockReturnValue(element);
    let render: ((rows: { start: number; end: number }) => void) | undefined;
    const stopped = vi.fn();
    const onRender = vi.fn((listener: typeof render) => {
      render = listener;
      return { dispose: stopped };
    });
    Object.defineProperty(term, "onRender", { get: () => onRender });
    const bitmap = { width: 40, height: 10, close: vi.fn() };
    const layer = createImageLayer(term, async () => bitmap as never);
    const write = (text: string) =>
      new Promise<void>((done) => term.write(layer.take(text), done));

    await write("no image\r\n");
    expect(onRender).not.toHaveBeenCalled();
    await write(`\x1b_Ga=T,U=1,f=100,i=7,c=4,r=2;${pngOf(40, 10)}\x1b\\`);
    await write(` \x1b[38;5;7m${P}${M0}${M0}${P}${P}${P}\r\n ${P}${M1}${M0}`);
    await vi.waitFor(() => expect(screen.children).toHaveLength(1));
    calls.length = 0;
    render?.({ start: 0, end: 0 });
    expect(calls).toEqual([]);
    render?.({ start: 0, end: 3 });
    // 4 x 2 cells of 10 x 20 pixels; the image is 40 x 10, in the middle.
    expect(calls.filter(([name]) => name !== "clearRect")).toEqual([
      ["save"],
      ["beginPath"],
      ["rect", 10, 20, 40, 20],
      ["rect", 10, 40, 10, 20],
      ["clip"],
      ["drawImage", bitmap, 10, 35, 40, 10],
      ["restore"],
    ]);

    layer.take("\x1bc");
    await vi.waitFor(() => expect(screen.children).toHaveLength(0));
    expect(stopped).toHaveBeenCalledOnce();
    expect(bitmap.close).toHaveBeenCalledOnce();
    layer.dispose();
    term.dispose();
    vi.restoreAllMocks();
  });
});
