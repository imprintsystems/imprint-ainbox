// Logistic regression for one label: p(label | embedding) = sigmoid(w·x + b). Full-batch gradient
// descent with per-example weights (the owner's labels count 1, jev's 0.5), classes balanced (a label
// is usually rare), and an L2 penalty that keeps the weights small. A few thousand 384-number vectors
// train in well under a second.
export interface Example {
  x: ArrayLike<number>;
  y: 0 | 1;
  /** 1 for the owner's own labels and corrections, 0.5 for jev's. */
  w: number;
}

export interface Model {
  weights: number[];
  bias: number;
}

const sigmoid = (z: number) => (z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z)));

export function predict(m: Model, x: ArrayLike<number>): number {
  let z = m.bias;
  for (let i = 0; i < m.weights.length; i++) z += m.weights[i] * x[i];
  return sigmoid(z);
}

export function train(examples: Example[], opts: { epochs?: number; rate?: number; l2?: number } = {}): Model {
  const { epochs = 300, rate = 0.5, l2 = 1e-3 } = opts;
  const dim = examples[0]?.x.length ?? 0;
  const weights = new Array<number>(dim).fill(0);
  let bias = 0;
  // Balance: positives and negatives weigh the same in total.
  const pos = examples.filter((e) => e.y === 1).reduce((n, e) => n + e.w, 0);
  const neg = examples.filter((e) => e.y === 0).reduce((n, e) => n + e.w, 0);
  if (!pos || !neg) return { weights, bias: pos ? 5 : -5 };
  const scale = (e: Example) => e.w * (e.y === 1 ? 0.5 / pos : 0.5 / neg);
  const grad = new Array<number>(dim);
  for (let epoch = 0; epoch < epochs; epoch++) {
    grad.fill(0);
    let gb = 0;
    for (const e of examples) {
      const err = (predict({ weights, bias }, e.x) - e.y) * scale(e);
      for (let i = 0; i < dim; i++) grad[i] += err * e.x[i];
      gb += err;
    }
    for (let i = 0; i < dim; i++) weights[i] -= rate * (grad[i] + l2 * weights[i]);
    bias -= rate * gb;
  }
  return { weights, bias };
}

/** Balanced, weighted log loss: lower is better. Used to keep a new model only if it is no worse. */
export function loss(m: Model, examples: Example[]): number {
  const pos = examples.filter((e) => e.y === 1).reduce((n, e) => n + e.w, 0);
  const neg = examples.filter((e) => e.y === 0).reduce((n, e) => n + e.w, 0);
  if (!pos || !neg) return Infinity;
  let total = 0;
  for (const e of examples) {
    const p = Math.min(1 - 1e-7, Math.max(1e-7, predict(m, e.x)));
    total -= (e.y === 1 ? Math.log(p) * (0.5 / pos) : Math.log(1 - p) * (0.5 / neg)) * e.w;
  }
  return total;
}
