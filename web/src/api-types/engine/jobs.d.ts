import type { Channel, Followup, ShadowPattern, Store } from "./types";
export type JobTone = "good" | "warn" | "muted" | "busy";
export interface JobView {
    key: string;
    title: string;
    blurb: string;
    app: Channel | "gdrive";
    loopIds: string[];
    personIds: string[];
    patterns: ShadowPattern[];
    latest?: string;
    status: {
        text: string;
        tone: JobTone;
    };
    followups?: (Followup & {
        person: string;
        sample?: boolean;
    })[];
}
export declare function jobsView(store: Store): JobView[];
