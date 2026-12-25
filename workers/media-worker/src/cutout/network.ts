// Runs the network that finds a person, with plain loops like the face
// detector. Channels lie next to each other in every layer.
import { type Layer, mix } from "../faces/network.ts";
import type { Model, Step } from "./tflite.ts";

const layer = (width: number, height: number, channels: number): Layer => ({
  width, height, channels, data: new Float32Array(width * height * channels),
});
/** Zeros before the first pixel, so that the result has one pixel for every step. */
const before = (length: number, size: number, stride: number) =>
  Math.floor(Math.max(0, (Math.ceil(length / stride) - 1) * stride + size - length) / 2);

/** One filter for each channel. */
function depthwise(input: Layer, kernel: Float32Array, size: number, bias: Float32Array, stride: number): Layer {
  const { width, height, channels, data } = input;
  const output = layer(Math.ceil(width / stride), Math.ceil(height / stride), channels);
  const to = output.data;
  const [left, top] = [before(width, size, stride), before(height, size, stride)];
  const row = output.width * channels;
  for (let y = 0; y < output.height; y += 1) {
    const line = y * row;
    for (let at = line; at < line + row; at += channels) to.set(bias, at);
    // One weight after the other over a whole line, which the engine turns into quick code.
    for (let ky = 0; ky < size; ky += 1) {
      const fromY = y * stride + ky - top;
      if (fromY < 0 || fromY >= height) continue;
      for (let kx = 0; kx < size; kx += 1) {
        const w = (ky * size + kx) * channels;
        const shift = kx - left;
        const first = shift < 0 ? Math.ceil(-shift / stride) : 0;
        const last = Math.min(output.width - 1, Math.floor((width - 1 - shift) / stride));
        let from = (fromY * width + first * stride + shift) * channels;
        const skip = (stride - 1) * channels;
        for (let at = line + first * channels, end = line + (last + 1) * channels; at < end; from += skip) {
          for (let c = 0; c < channels; c += 1, at += 1, from += 1) to[at] = to[at]! + data[from]! * kernel[w + c]!;
        }
      }
    }
  }
  return output;
}

/** The first layer, which looks at all colors at once. */
function convolve(input: Layer, kernel: Float32Array, size: number, bias: Float32Array, stride: number): Layer {
  const { width, height, channels, data } = input;
  const output = layer(Math.ceil(width / stride), Math.ceil(height / stride), bias.length);
  const outputs = bias.length;
  const to = output.data;
  const [left, top] = [before(width, size, stride), before(height, size, stride)];
  const cells = size * size * channels;
  // The weights of all results for one value lie next to each other.
  const turned = kernel.map((_, at) => kernel[(at % outputs) * cells + Math.floor(at / outputs)]!);
  for (let y = 0, at = 0; y < output.height; y += 1) {
    for (let x = 0; x < output.width; x += 1, at += outputs) {
      for (let out = 0; out < outputs; out += 1) to[at + out] = bias[out]!;
      for (let ky = 0; ky < size; ky += 1) {
        const fromY = y * stride + ky - top;
        if (fromY < 0 || fromY >= height) continue;
        for (let kx = 0; kx < size; kx += 1) {
          const fromX = x * stride + kx - left;
          if (fromX < 0 || fromX >= width) continue;
          for (let c = 0; c < channels; c += 1) {
            const value = data[(fromY * width + fromX) * channels + c]!;
            const w = ((ky * size + kx) * channels + c) * outputs;
            for (let out = 0; out < outputs; out += 1) to[at + out] = to[at + out]! + value * turned[w + out]!;
          }
        }
      }
    }
  }
  return output;
}

function average({ width, height, channels, data }: Layer): Layer {
  const output = layer(1, 1, channels);
  for (let i = 0; i < data.length; i += 1) output.data[i % channels]! += data[i]!;
  for (let c = 0; c < channels; c += 1) output.data[c]! /= width * height;
  return output;
}

function resize(input: Layer, width: number, height: number, corners: Step["corners"]): Layer {
  const { channels, data } = input;
  const output = layer(width, height, channels);
  const place = (at: number, from: number, to: number): [number, number, number] => {
    const exact = corners === "aligned" ? (at * (from - 1)) / Math.max(1, to - 1) : corners === "half" ? ((at + 0.5) * from) / to - 0.5 : (at * from) / to;
    const clamped = Math.min(from - 1, Math.max(0, exact));
    const low = Math.floor(clamped);
    return [low, Math.min(from - 1, low + 1), clamped - low];
  };
  const columns = Array.from({ length: width }, (_, x) => place(x, input.width, width));
  for (let y = 0, at = 0; y < height; y += 1) {
    const [top, bottom, down] = place(y, input.height, height);
    for (const [left, right, across] of columns) {
      const [a, b] = [(top * input.width + left) * channels, (top * input.width + right) * channels];
      const [c, d] = [(bottom * input.width + left) * channels, (bottom * input.width + right) * channels];
      for (let i = 0; i < channels; i += 1) {
        const upper = data[a + i]! + (data[b + i]! - data[a + i]!) * across;
        const lower = data[c + i]! + (data[d + i]! - data[c + i]!) * across;
        output.data[at++] = upper + (lower - upper) * down;
      }
    }
  }
  return output;
}

/** Every pixel becomes 2x2 pixels of one channel. */
function enlarge(input: Layer, kernel: Float32Array, bias: number): Layer {
  const { width, height, channels, data } = input;
  const output = layer(width * 2, height * 2, 1);
  for (let y = 0; y < output.height; y += 1) {
    for (let x = 0; x < output.width; x += 1) {
      const from = ((y >> 1) * width + (x >> 1)) * channels;
      const w = ((y & 1) * 2 + (x & 1)) * channels;
      let sum = bias;
      for (let c = 0; c < channels; c += 1) sum += data[from + c]! * kernel[w + c]!;
      output.data[y * output.width + x] = sum;
    }
  }
  return output;
}

/** Of two layers, one may have a single pixel that counts for all. */
function join(first: Layer, second: Layer, isSum: boolean): Layer {
  const [large, small] = first.data.length >= second.data.length ? [first, second] : [second, first];
  const [a, b, { channels }] = [large.data, small.data, large];
  const data = new Float32Array(a.length);
  if (a.length === b.length) {
    if (isSum) for (let i = 0; i < data.length; i += 1) data[i] = a[i]! + b[i]!;
    else for (let i = 0; i < data.length; i += 1) data[i] = a[i]! * b[i]!;
  } else {
    if (b.length !== channels || isSum) throw new Error("the model joins layers of different sizes");
    for (let i = 0; i < data.length; i += channels) for (let c = 0; c < channels; c += 1) data[i + c] = a[i + c]! * b[c]!;
  }
  return { ...large, data };
}

function relu(input: Layer): Layer {
  const from = input.data;
  const data = new Float32Array(from.length);
  for (let i = 0; i < data.length; i += 1) {
    const value = from[i]!;
    if (value > 0) data[i] = value;
  }
  return { ...input, data };
}
function swish(input: Layer): Layer {
  const from = input.data;
  const data = new Float32Array(from.length);
  for (let i = 0; i < data.length; i += 1) {
    const value = from[i]!;
    if (value > -3) data[i] = value >= 3 ? value : (value * (value + 3)) / 6;
  }
  return { ...input, data };
}

export function runModel({ steps, shapes, weights, input, output }: Model, picture: Layer): Layer {
  const values = new Map([[input, picture]]);
  for (const { op, inputs, output: to, stride, isRelu, corners } of steps) {
    const first = values.get(inputs[0]!);
    if (!first) throw new Error("the model reads a value before it is made");
    const next = (): Layer => {
      switch (op) {
        case "conv":
        case "depthwise": {
          const [kernel, bias] = [weights.get(inputs[1]!), weights.get(inputs[2]!)];
          const [, size] = shapes[inputs[1]!] ?? [];
          if (!kernel || !bias || !size) throw new Error("the model has a layer without weights");
          if (op === "depthwise") return depthwise(first, kernel, size, bias, stride);
          return size === 1 && stride === 1 ? mix(first, kernel, bias) : convolve(first, kernel, size, bias, stride);
        }
        case "enlarge": {
          const [kernel, bias] = [weights.get(inputs[1]!), weights.get(inputs[2]!)];
          if (!kernel || bias?.length !== 1) throw new Error("the model has a layer without weights");
          return enlarge(first, kernel, bias[0]!);
        }
        case "add":
        case "multiply": {
          const second = values.get(inputs[1]!);
          if (!second) throw new Error("the model reads a value before it is made");
          return join(first, second, op === "add");
        }
        case "average":
          return average(first);
        case "resize": {
          const [, height, width] = shapes[to] ?? [];
          if (!width || !height) throw new Error("the model has a size that is not known");
          return resize(first, width, height, corners);
        }
        case "relu":
          return relu(first);
        case "swish":
          return swish(first);
        case "sigmoid":
          return { ...first, data: first.data.map((value) => 1 / (1 + Math.exp(-value))) };
      }
    };
    const made = next();
    values.set(to, isRelu ? relu(made) : made);
  }
  return values.get(output)!;
}
