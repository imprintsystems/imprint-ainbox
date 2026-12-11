import type { RawSignal, TriggerType } from "./types";
export type Triage = {
    actionable: true;
    trigger: TriggerType;
    coldPitch: boolean;
} | {
    actionable: false;
    reason: string;
};
export declare function triage(signal: RawSignal, knownContact: boolean): Triage;
