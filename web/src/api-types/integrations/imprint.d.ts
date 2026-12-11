export declare function daemonKnown(): boolean | null;
export declare function daemonUrl(): Promise<string | null>;
export interface WritingContext {
    summary: string;
    rules: string[];
    examples: number;
    examplesToRecipient: number;
    fixes: number;
    text: string;
}
export declare function writingContext(request: string, recipient: string): Promise<WritingContext | null>;
export interface Fact {
    claim: string;
    subject: string;
}
export declare function factsAbout(facts: Fact[], name: string): Fact[];
export declare function recall(name: string): Promise<Fact[]>;
export declare function addRule(statement: string, context: string): Promise<boolean>;
