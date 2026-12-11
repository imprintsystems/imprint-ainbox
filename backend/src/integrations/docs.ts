const FLAT = /flat|fixed (fee|price)|project fee/i;
const HOURLY = /per hour|\/hour|hourly/i;
const TERMS = /(\d{2})\s*%\s*(up ?front|on signing)/i;

export function extractStyleNotes(texts: string[]): string[] {
  const all = texts.join("\n");
  const notes: string[] = [];
  const flat = texts.filter((t) => FLAT.test(t)).length;
  const hourly = texts.filter((t) => HOURLY.test(t)).length;
  if (flat >= hourly) notes.push("Flat project fee, no hourly breakdown");
  else notes.push("Hourly rate with estimate");
  const terms = all.match(TERMS);
  if (terms) notes.push(`${terms[1]}% on signing, rest on delivery`);
  const headings = [...new Set(all.split("\n").filter((l) => l.startsWith("## ")).map((l) => l.slice(3).trim()))];
  if (headings.length) notes.push(`Sections: ${headings.slice(0, 5).join(", ")}`);
  if (/valid (for|until)/i.test(all)) notes.push("Offer valid for 30 days");
  return notes;
}

export const SAMPLE_PROPOSALS: { title: string; text: string }[] = [
  {
    title: "Oakline pilot proposal.pdf",
    text: "# Oakline x Imprint pilot\n## Goal\nCut reply time for the sales team.\n## Scope\nGmail, Attio, 8 seats.\n## Price\nProject fee: EUR 9,000 flat.\n## Terms\n50% on signing, 50% on go-live. Valid for 30 days.",
  },
  {
    title: "Brightside rollout.docx",
    text: "# Brightside rollout\n## Goal\nOne inbox for founders.\n## Scope\nGmail, WhatsApp, HubSpot.\n## Price\nFixed fee EUR 14,500.\n## Terms\n50% upfront, rest on delivery. Valid for 30 days.",
  },
  {
    title: "Kettle & Co proposal.pdf",
    text: "# Kettle & Co\n## Goal\nFollow-ups that never slip.\n## Scope\nGranola, Gmail, Attio.\n## Price\nProject fee EUR 7,500 flat.\n## Terms\n50% on signing. Valid for 30 days.",
  },
];
