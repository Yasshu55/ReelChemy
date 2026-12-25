// Reads the few parts of a TensorFlow Lite file that a small network needs. The
// format is a FlatBuffer: tables whose fields are found through offsets.
// Field numbers from https://github.com/tensorflow/tensorflow/blob/master/tensorflow/compiler/mlir/lite/schema/schema.fbs

export type Op = "add" | "average" | "conv" | "depthwise" | "sigmoid" | "multiply" | "relu" | "resize" | "swish" | "enlarge";
export interface Step {
  op: Op;
  /** Positions of the values it reads. */
  inputs: number[];
  output: number;
  stride: number;
  isRelu: boolean;
  /** Only of "resize". */
  corners: "aligned" | "half" | "none";
}
export interface Model {
  steps: Step[];
  shapes: number[][];
  weights: Map<number, Float32Array>;
  input: number;
  output: number;
}

const OPS: Record<number, Op> = { 0: "add", 1: "average", 3: "conv", 4: "depthwise", 14: "sigmoid", 18: "multiply", 19: "relu", 23: "resize", 117: "swish" };
const DEQUANTIZE = 6;
const CUSTOM = 32;
const [FLOAT32, FLOAT16, INT32] = [0, 1, 2];
const damaged = () => new Error("the model file is damaged");

/** Half of the usual size: 1 bit sign, 5 bits exponent, 10 bits fraction. */
function widen(half: number): number {
  const sign = half & 0x8000 ? -1 : 1;
  const exponent = (half >> 10) & 31;
  const fraction = half & 1023;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  if (exponent === 31) throw damaged();
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

export function readModel(file: Uint8Array): Model {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  const follow = (at: number) => at + view.getUint32(at, true);
  /** Where a field of a table is, or null if it has its default value. */
  const field = (table: number, number: number): number | null => {
    const layout = table - view.getInt32(table, true);
    if (4 + 2 * number >= view.getUint16(layout, true)) return null;
    const offset = view.getUint16(layout + 4 + 2 * number, true);
    return offset === 0 ? null : table + offset;
  };
  const byte = (table: number, number: number) => {
    const at = field(table, number);
    return at === null ? 0 : view.getUint8(at);
  };
  const integer = (table: number, number: number) => {
    const at = field(table, number);
    return at === null ? 0 : view.getInt32(at, true);
  };
  const child = (table: number, number: number) => {
    const at = field(table, number);
    if (at === null) throw damaged();
    return follow(at);
  };
  const list = (table: number, number: number) => {
    const at = field(table, number);
    if (at === null) return { start: 0, length: 0 };
    const vector = follow(at);
    return { start: vector + 4, length: view.getUint32(vector, true) };
  };
  const tables = (table: number, number: number) => {
    const { start, length } = list(table, number);
    return Array.from({ length }, (_, index) => follow(start + 4 * index));
  };
  const integers = (table: number, number: number) => {
    const { start, length } = list(table, number);
    return Array.from({ length }, (_, index) => view.getInt32(start + 4 * index, true));
  };

  const root = follow(0);
  const codes = tables(root, 1).map((code) => Math.max(byte(code, 0), integer(code, 3)));
  const buffers = tables(root, 4).map((buffer) => list(buffer, 0));
  const [graph] = tables(root, 2);
  if (graph === undefined) throw damaged();
  const tensors = tables(graph, 0);
  const shapes = tensors.map((tensor) => integers(tensor, 0));
  const weights = new Map<number, Float32Array>();
  tensors.forEach((tensor, index) => {
    const { start, length } = buffers[integer(tensor, 2)] ?? { start: 0, length: 0 };
    const type = byte(tensor, 1);
    if (length === 0 || type === INT32) return;
    if (type === FLOAT16) weights.set(index, Float32Array.from({ length: length / 2 }, (_, i) => widen(view.getUint16(start + 2 * i, true))));
    else if (type === FLOAT32) weights.set(index, Float32Array.from({ length: length / 4 }, (_, i) => view.getFloat32(start + 4 * i, true)));
    else throw new Error("the model has an unknown kind of number");
  });

  const steps: Step[] = [];
  for (const operator of tables(graph, 3)) {
    const code = codes[integer(operator, 0)] ?? -1;
    const inputs = integers(operator, 1);
    const [output] = integers(operator, 2);
    if (output === undefined || inputs[0] === undefined) throw damaged();
    if (code === DEQUANTIZE) {
      // The numbers were widened above.
      const data = weights.get(inputs[0]);
      if (!data) throw damaged();
      weights.set(output, data);
      continue;
    }
    // The only custom step makes the picture twice as large.
    const op = code === CUSTOM ? "enlarge" : OPS[code];
    if (!op) throw new Error(`the model has an unknown step: ${code}`);
    const step: Step = { op, inputs, output, stride: 1, isRelu: false, corners: "none" };
    if (op === "conv" || op === "depthwise") {
      const options = child(operator, 4);
      step.stride = integer(options, 1);
      const activation = byte(options, op === "conv" ? 3 : 4);
      // A single pixel needs no border, so its kind does not matter.
      const isPixel = shapes[inputs[1] ?? -1]?.[1] === 1;
      if ((byte(options, 0) !== 0 && !isPixel) || activation > 1) throw new Error("the model has an unknown kind of layer");
      step.isRelu = activation === 1;
    }
    if (op === "resize") {
      const options = child(operator, 4);
      step.corners = byte(options, 2) ? "aligned" : byte(options, 3) ? "half" : "none";
    }
    steps.push(step);
  }
  const [input] = integers(graph, 1);
  const [output] = integers(graph, 2);
  if (input === undefined || output === undefined) throw damaged();
  return { steps, shapes, weights, input, output };
}
