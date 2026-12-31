declare module '@ffmpeg/core' {
  interface Core {
    FS: {
      filesystems: { WORKERFS: object };
      mkdir(path: string): void;
      mount(fs: object, options: { blobs: { name: string; data: Blob }[] }, path: string): void;
      unmount(path: string): void;
      readFile(name: string): Uint8Array<ArrayBuffer>;
      stat(name: string): { size: number };
      unlink(name: string): void;
    };
    reset(): void;
    setTimeout(ms: number): void;
    setLogger(handler: (entry: { type: string; message: string }) => void): void;
    exec(...args: string[]): number;
    ffprobe(...args: string[]): number;
  }
  export default function createCore(options: { wasmBinary: ArrayBuffer }): Promise<Core>;
}
