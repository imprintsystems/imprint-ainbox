export type Tls = "ssl" | "starttls";
export interface ServerSettings {
    host: string;
    port: number;
    tls: Tls;
}
export interface MailSettings {
    imap: ServerSettings;
    smtp: ServerSettings;
    /** The login name: usually the address, sometimes only its local part. */
    username: string;
    /** Where the settings came from, shown to the owner. */
    source: "known" | "provider" | "ispdb" | "mx" | "guess" | "manual";
    /** Gmail: labels, threads and categories work over IMAP; a normal password is refused (app password or Google sign-in). */
    provider: "gmail" | "imap";
}
export declare const isGmailHost: (host: string) => boolean;
export declare function domainOf(email: string): string;
/** The settings in a Thunderbird autoconfig file (config-v1.1.xml), or null when it has no IMAP + SMTP pair. */
export declare function parseAutoconfig(xml: string, email: string): Omit<MailSettings, "source"> | null;
export interface Lookup {
    fetchText(url: string): Promise<string | null>;
    mx(domain: string): Promise<string[]>;
}
/** Every candidate, best first. The last ones are guesses that the login test confirms or rules out. */
export declare function findSettings(email: string, lookup?: Lookup): Promise<MailSettings[]>;
