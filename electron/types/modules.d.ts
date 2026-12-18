declare module "tesseract-wasm" {
  export const layoutFlags: {
    StartOfLine: number;
    EndOfLine: number;
  };
  export type IntRect = {
    left: number;
    top: number;
    right: number;
    bottom: number;
  };
  export type TextUnit = "line" | "word";
  export type TextItem = {
    rect: IntRect;
    flags: number;
    confidence: number;
    text: string;
  };
  export class OCREngine {
    destroy(): void;
    getVariable(name: string): string;
    setVariable(name: string, value: string): void;
    loadModel(model: Uint8Array | ArrayBuffer): void;
    loadImage(image: ImageBitmap | ImageData): void;
    clearImage(): void;
    getTextBoxes(unit: TextUnit): TextItem[];
    getText(): string;
  }
  export function supportsFastBuild(): boolean;
  export function createOCREngine(options?: {
    wasmBinary?: Uint8Array | ArrayBuffer;
    progressChannel?: MessagePort;
  }): Promise<OCREngine>;
}
