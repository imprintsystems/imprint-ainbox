export declare function cleanEnv(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/** Our environment, cleaned, with the shell's PATH first. Asked once, then kept. */
export declare function userEnv(): Promise<NodeJS.ProcessEnv>;
/** Tests: ask again. */
export declare const resetUserEnv: () => void;
