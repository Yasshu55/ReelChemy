// Runs the convolutions of the face detector. It is small enough that plain
// loops do, so the worker needs no native library for it.
import type { Graph, Node } from "./onnx.ts";

/** Channels lie next to each other, so one pixel is one run of numbers. */
export interface Layer {
  width: number;
  height: number;
  channels: number;
  data: Float32Array;
}

const layer = (width: number, height: number, channels: number): Layer => ({
  width, height, channels, data: new Float32Array(width * height * channels),
});

/** 1x1: mixes the channels of each pixel. Four results at a time, which is twice as fast. */
export function mix(input: Layer, weights: Float32Array, bias: Float32Array): Layer {
  const inputs = input.channels;
  const outputs = bias.length;
  const output = layer(input.width, input.height, outputs);
  const from = input.data;
  const to = output.data;
  const whole = outputs - (outputs % 4);
  for (let start = 0, at = 0; start < from.length; start += inputs, at += outputs) {
    let channel = 0;
    for (; channel < whole; channel += 4) {
      let a = bias[channel]!;
      let b = bias[channel + 1]!;
      let c = bias[channel + 2]!;
      let d = bias[channel + 3]!;
      const first = channel * inputs;
      const second = first + inputs;
      const third = second + inputs;
      const fourth = third + inputs;
      for (let i = 0; i < inputs; i += 1) {
        const value = from[start + i]!;
        // About half of all values are zero, because negative ones were cut off.
        if (value === 0) continue;
        a += value * weights[first + i]!;
        b += value * weights[second + i]!;
        c += value * weights[third + i]!;
        d += value * weights[fourth + i]!;
      }
      to[at + channel] = a;
      to[at + channel + 1] = b;
      to[at + channel + 2] = c;
      to[at + channel + 3] = d;
    }
    for (; channel < outputs; channel += 1) {
      let sum = bias[channel]!;
      for (let i = 0; i < inputs; i += 1) sum += from[start + i]! * weights[channel * inputs + i]!;
      to[at + channel] = sum;
    }
  }
  return output;
}

/** Adds a line of zeros on every side, so that the loops need no special case. */
function pad({ width, height, channels, data }: Layer): Layer {
  const output = layer(width + 2, height + 2, channels);
  for (let y = 0; y < height; y += 1) {
    output.data.set(data.subarray(y * width * channels, (y + 1) * width * channels), ((y + 1) * output.width + 1) * channels);
  }
  return output;
}

/** 3x3 on each channel by itself, with a border of zeros. */
function filter(input: Layer, weights: Float32Array, bias: Float32Array): Layer {
  const { width, height, channels } = input;
  const { data, width: padded } = pad(input);
  const output = layer(width, height, channels);
  const to = output.data;
  const line = padded * channels;
  const row = width * channels;
  for (let channel = 0; channel < channels; channel += 1) {
    const w = weights.subarray(channel * 9, channel * 9 + 9);
    const [a, b, c, d, e, f, g, h, i] = [w[0]!, w[1]!, w[2]!, w[3]!, w[4]!, w[5]!, w[6]!, w[7]!, w[8]!];
    const start = bias[channel]!;
    for (let y = 0; y < height; y += 1) {
      let at = y * row + channel;
      let top = y * line + channel;
      for (const end = at + row; at < end; at += channels, top += channels) {
        const middle = top + line;
        const below = middle + line;
        to[at] = start
          + data[top]! * a + data[top + channels]! * b + data[top + 2 * channels]! * c
          + data[middle]! * d + data[middle + channels]! * e + data[middle + 2 * channels]! * f
          + data[below]! * g + data[below + channels]! * h + data[below + 2 * channels]! * i;
      }
    }
  }
  return output;
}

/** The first layer: 3x3 over all channels, on every second pixel. */
function shrink(input: Layer, weights: Float32Array, bias: Float32Array): Layer {
  const { channels } = input;
  const { data, width: padded } = pad(input);
  const output = layer(input.width >> 1, input.height >> 1, bias.length);
  const run = 3 * channels;
  // In the order in which the picture is read.
  const kernel = weights.map((_, at) => {
    const [out, cell] = [Math.floor(at / (9 * channels)), at % (9 * channels)];
    return weights[out * 9 * channels + (cell % channels) * 9 + Math.floor(cell / channels)]!;
  });
  for (let y = 0, at = 0; y < output.height; y += 1) {
    for (let x = 0; x < output.width; x += 1) {
      const top = (y * 2 * padded + x * 2) * channels;
      const middle = top + padded * channels;
      const below = middle + padded * channels;
      for (let out = 0, w = 0; out < bias.length; out += 1, w += 3 * run) {
        let sum = bias[out]!;
        for (let i = 0; i < run; i += 1) {
          sum += data[top + i]! * kernel[w + i]! + data[middle + i]! * kernel[w + run + i]! + data[below + i]! * kernel[w + 2 * run + i]!;
        }
        output.data[at++] = sum;
      }
    }
  }
  return output;
}

/** The largest of every 2x2 pixels. */
function halve({ width, height, channels, data }: Layer): Layer {
  const output = layer(width >> 1, height >> 1, channels);
  for (let y = 0, at = 0; y < output.height; y += 1) {
    for (let x = 0; x < output.width; x += 1) {
      const from = (y * 2 * width + x * 2) * channels;
      const below = from + width * channels;
      for (let c = 0; c < channels; c += 1) {
        output.data[at++] = Math.max(data[from + c]!, data[from + channels + c]!, data[below + c]!, data[below + channels + c]!);
      }
    }
  }
  return output;
}

function double({ width, height, channels, data }: Layer): Layer {
  const output = layer(width * 2, height * 2, channels);
  for (let y = 0, at = 0; y < output.height; y += 1) {
    for (let x = 0; x < output.width; x += 1) {
      const from = ((y >> 1) * width + (x >> 1)) * channels;
      for (let c = 0; c < channels; c += 1) output.data[at++] = data[from + c]!;
    }
  }
  return output;
}

function convolve(node: Node, input: Layer, weights: Graph["weights"]): Layer {
  const [kernel, bias] = [weights.get(node.inputs[1] ?? ""), weights.get(node.inputs[2] ?? "")];
  if (!kernel || !bias) throw new Error("the model has a layer without weights");
  const [, inputs, size] = kernel.shape;
  const [stride] = node.attributes.get("strides") ?? [1];
  if (size === 1) return mix(input, kernel.data, bias.data);
  if (stride === 2) return shrink(input, kernel.data, bias.data);
  if (inputs === 1 && kernel.shape[0] === input.channels) return filter(input, kernel.data, bias.data);
  throw new Error("the model has an unknown kind of layer");
}

/**
 * Runs the network and gives back the raw values that its outputs are made of,
 * by output name. What only reorders numbers is skipped.
 */
export function run({ nodes, weights }: Graph, input: Layer, wanted: ReadonlySet<string>): Map<string, Layer> {
  // Backwards from the wanted outputs, to leave out what nobody asked for.
  const needed = new Set(wanted);
  const plan = nodes.toReversed().filter((node) => {
    if (!needed.has(node.output)) return false;
    for (const name of node.inputs) needed.add(name);
    return true;
  }).reverse();
  const values = new Map([["input", input]]);
  for (const node of plan) {
    const first = values.get(node.inputs[0] ?? "");
    if (!first) throw new Error("the model reads a value before it is made");
    const next = (): Layer => {
      switch (node.op) {
        case "Conv":
          return convolve(node, first, weights);
        case "Relu":
          for (let i = 0; i < first.data.length; i += 1) if (first.data[i]! < 0) first.data[i] = 0;
          return first;
        case "MaxPool":
          return halve(first);
        case "Resize":
          return double(first);
        case "Add": {
          const second = values.get(node.inputs[1] ?? "");
          if (second?.data.length !== first.data.length) throw new Error("the model adds layers of different sizes");
          return { ...first, data: first.data.map((value, i) => value + second.data[i]!) };
        }
        case "Transpose":
        case "Reshape":
          return first;
        case "Sigmoid":
          return { ...first, data: first.data.map((value) => 1 / (1 + Math.exp(-value))) };
        default:
          throw new Error(`the model has an unknown step: ${node.op}`);
      }
    };
    values.set(node.output, next());
  }
  return new Map([...wanted].map((name) => [name, values.get(name)!]));
}
