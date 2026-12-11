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
export declare function predict(m: Model, x: ArrayLike<number>): number;
export declare function train(examples: Example[], opts?: {
    epochs?: number;
    rate?: number;
    l2?: number;
}): Model;
/** Balanced, weighted log loss: lower is better. Used to keep a new model only if it is no worse. */
export declare function loss(m: Model, examples: Example[]): number;
