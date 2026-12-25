// Reads the few parts of an ONNX file that a small network needs. The format is
// protobuf: numbered fields, each a number or a run of bytes.

export interface Node {
  op: string;
  inputs: string[];
  output: string;
  /** Integer attributes, such as strides and group. */
  attributes: Map<string, number[]>;
}
export interface Tensor {
  shape: number[];
  data: Float32Array;
}
export interface Graph {
  nodes: Node[];
  weights: Map<string, Tensor>;
}

type Field = [number: number, value: number | Uint8Array];
const FLOAT = 1;

function readFields(bytes: Uint8Array): Field[] {
  const fields: Field[] = [];
  let at = 0;
  const number = () => {
    let [value, scale] = [0, 1];
    for (;;) {
      const byte = bytes[at++];
      if (byte === undefined) throw new Error("the model file is damaged");
      value += (byte & 127) * scale;
      if (byte < 128) return value;
      scale *= 128;
    }
  };
  const take = (length: number) => bytes.subarray(at, (at += length));
  while (at < bytes.length) {
    const key = number();
    const [field, kind] = [Math.floor(key / 8), key % 8];
    if (kind === 0) fields.push([field, number()]);
    else if (kind === 1) fields.push([field, take(8)]);
    else if (kind === 2) fields.push([field, take(number())]);
    else if (kind === 5) fields.push([field, take(4)]);
    else throw new Error("the model file is damaged");
  }
  return fields;
}

const all = (fields: Field[], field: number) => fields.flatMap(([at, value]) => (at === field ? [value] : []));
const parts = (fields: Field[], field: number) => all(fields, field).filter((value) => typeof value !== "number");
const numbers = (fields: Field[], field: number) => all(fields, field).filter((value) => typeof value === "number");
const texts = (fields: Field[], field: number) => parts(fields, field).map((bytes) => new TextDecoder().decode(bytes));

/** Field numbers from https://github.com/onnx/onnx/blob/main/onnx/onnx.proto */
export function readGraph(file: Uint8Array): Graph {
  const [graph] = parts(readFields(file), 7);
  if (!graph) throw new Error("the model file is damaged");
  const fields = readFields(graph);
  const weights = new Map<string, Tensor>();
  for (const bytes of parts(fields, 5)) {
    const tensor = readFields(bytes);
    const [raw] = parts(tensor, 9);
    const [name] = texts(tensor, 8);
    if (!raw || name === undefined || numbers(tensor, 2)[0] !== FLOAT) continue;
    // Copied, because the numbers may start anywhere in the file.
    weights.set(name, { shape: numbers(tensor, 1), data: new Float32Array(Uint8Array.from(raw).buffer) });
  }
  const nodes = parts(fields, 1).map((bytes): Node => {
    const node = readFields(bytes);
    const attributes = new Map<string, number[]>();
    for (const attribute of parts(node, 5).map(readFields)) {
      attributes.set(texts(attribute, 1)[0] ?? "", [...numbers(attribute, 3), ...numbers(attribute, 8)]);
    }
    return { op: texts(node, 4)[0] ?? "", inputs: texts(node, 1), output: texts(node, 2)[0] ?? "", attributes };
  });
  return { nodes, weights };
}
