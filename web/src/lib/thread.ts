// Which email thread a message belongs to, for the dividers in a conversation: the subject without
// reply/forward prefixes (English, German, French, Spanish), repeated or not, case and spaces ignored.
const PREFIX = /^\s*(re|fwd?|aw|wg|tr|rv|réf)\s*(\[\d+\])?\s*:\s*/i;

export function threadTopic(subject: string | undefined): string {
  let s = subject ?? "";
  while (PREFIX.test(s)) s = s.replace(PREFIX, "");
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** The subject to show on a divider: as written, without the prefixes. */
export function threadTitle(subject: string | undefined): string {
  let s = subject ?? "";
  while (PREFIX.test(s)) s = s.replace(PREFIX, "");
  return s.trim() || "(no subject)";
}
