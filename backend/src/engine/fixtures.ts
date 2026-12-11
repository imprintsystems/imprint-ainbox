import { id, log, now } from "@/db/store";
import type { CrmPayload, Lens, Person, RawSignal, Scope, ShadowPattern, Store } from "./types";

const H = 3_600_000;
const D = 24 * H;
const MIN = 60_000;

export const OWNER = {
  name: "Erik Lund",
  email: "erik@lund.example",
  company: "Imprint",
  profileMd:
    "Founder of Imprint. Sells pilots to 5 to 50 person sales teams. Baseline pilot price €9k to €15k flat. Signs off emails with \"Best,\" and \"Erik\". WhatsApp is short and warm.",
};

function person(p: Partial<Person> & Pick<Person, "displayName" | "scope">, hue: number): Person {
  return {
    id: id("per"),
    company: undefined,
    role: undefined,
    crmRecordId: null,
    identifiers: { emails: [], phones: [], linkedin: [], names: [p.displayName.toLowerCase()] },
    vipScore: 0.5,
    hue,
    ...p,
  };
}

function lens(scope: Scope, l: Omit<Lens, "id" | "scope" | "shareableWithTeam" | "active" | "updatedAt">, t: number): Lens {
  return { id: id("lens"), scope, shareableWithTeam: false, active: true, updatedAt: t, ...l };
}

function pattern(key: string, label: string, scope: Scope, matches: number, graduated = false): ShadowPattern {
  return {
    id: id("pat"),
    scope,
    patternKey: key,
    label,
    reversible: true,
    consecutiveMatches: matches,
    graduatedZeroTouch: graduated,
    userExplicitlyEnabledOutward: false,
    offerPending: false,
  };
}

function crmDiff(recordId: string, recordName: string, changes: CrmPayload["changes"], note: string): CrmPayload {
  return { crm: "attio", recordId, recordName, changes, note };
}

export function seedWorkspace(store: Store) {
  const t = now(store);
  store.owner = { ...OWNER };
  store.crm = {
    att_northwind: { id: "att_northwind", name: "Northwind pilot", fields: { Email: "maya@northwind.io", Stage: "Discovery", "Next step": "Scoping call", Amount: "-" }, notes: [] },
    att_helix: { id: "att_helix", name: "Helix Labs", fields: { Email: "jonas@helixlabs.com", Stage: "Qualified", Seats: "-" }, notes: [] },
    att_arcadia: { id: "att_arcadia", name: "Arcadia Capital", fields: { Email: "sofia@arcadia.vc", Stage: "Investor · Follow-up" }, notes: [] },
    att_lumen: { id: "att_lumen", name: "Lumen renewal", fields: { Email: "tom@lumen.de", Stage: "Renewal", "Contract length": "12 months" }, notes: [] },
    att_oakline: { id: "att_oakline", name: "Oakline", fields: { Email: "lea@oakline.com", Stage: "Discovery", "Next step": "-" }, notes: [] },
  };
  const people = [
    person({ displayName: "Maya Chen", company: "Northwind", role: "VP Sales", scope: "work", crmRecordId: "att_northwind", vipScore: 0.8, identifiers: { emails: ["maya@northwind.io"], phones: [], linkedin: ["mayachen"], names: ["maya chen"] } }, 12),
    person({ displayName: "Jonas Weber", company: "Helix Labs", role: "CEO", scope: "work", crmRecordId: "att_helix", vipScore: 0.7, identifiers: { emails: ["jonas@helixlabs.com"], phones: ["+4917612345678"], linkedin: ["jonasweber"], names: ["jonas weber"] } }, 200),
    person({ displayName: "Sofia Ramos", company: "Arcadia Capital", role: "Partner", scope: "work", crmRecordId: "att_arcadia", vipScore: 0.9, identifiers: { emails: ["sofia@arcadia.vc"], phones: [], linkedin: [], names: ["sofia ramos"] } }, 280),
    person({ displayName: "Tom Becker", company: "Lumen", role: "Head of RevOps", scope: "work", crmRecordId: "att_lumen", vipScore: 0.6, identifiers: { emails: ["tom@lumen.de"], phones: [], linkedin: [], names: ["tom becker"] } }, 140),
    person({ displayName: "Lea Fischer", company: "Oakline", role: "COO", scope: "work", crmRecordId: "att_oakline", identifiers: { emails: ["lea@oakline.com"], phones: [], linkedin: [], names: ["lea fischer"] } }, 60),
    person({ displayName: "David Kim", company: "Seedcamp", scope: "work", identifiers: { emails: ["david@seedcamp.com"], phones: [], linkedin: [], names: ["david kim"] } }, 320),
    person({ displayName: "Priya Nair", company: "Stripe", scope: "work", identifiers: { emails: ["priya@stripe.com"], phones: [], linkedin: [], names: ["priya nair"] } }, 100),
    person({ displayName: "Hanna", scope: "personal", identifiers: { emails: [], phones: ["+3548561234"], linkedin: [], names: ["hanna"] } }, 30),
  ];
  store.people = people;

  store.lenses = [
    lens("work", { domain: "tone", ruleKey: "sign_off", title: "Sign off Best, Erik", instruction: 'End emails with "Best," and "Erik" on the next line.', sourceLabel: "from your sent mail", confidence: 0.9, transform: "sign_off_best_erik" }, t),
    lens("work", { domain: "scheduling", ruleKey: "two_slots", title: "Offer two concrete slots", instruction: "When proposing a meeting, give two specific times instead of asking for availability.", sourceLabel: "from your sent mail", confidence: 0.8 }, t),
    lens("work", { domain: "crm", ruleKey: "log_next_step", title: "Every call gets a next step", instruction: "After each customer call, log the stage and one dated next step in Attio.", sourceLabel: "from your Attio history", confidence: 0.85 }, t),
    lens("personal", { domain: "tone", ruleKey: "no_signoff", title: "No sign-off on WhatsApp", instruction: "Personal chats are short and warm, with no sign-off.", sourceLabel: "from your WhatsApp", confidence: 0.85, transform: "no_signoff" }, t),
  ];
  store.neverRules = [
    { id: id("never"), scope: "work", matchType: "channel_topic", pattern: "linkedin:recruit|hiring for|open role", plainEnglish: "Never surface recruiter messages on LinkedIn", createdAt: t - 3 * D },
    { id: id("never"), scope: "work", matchType: "domain", pattern: "mailchimp.com", plainEnglish: "Never surface anything from mailchimp.com", createdAt: t - 5 * D },
  ];
  store.shadowPatterns = [
    pattern("crm_log_after_granola", "CRM updates after calls", "work", 4),
    pattern("crm_log_deal_email", "CRM updates from deal emails", "work", 2),
    pattern("archive_cold_pitch", "cold pitches archived", "work", 7, true),
  ];
  store.accounts = [
    { provider: "gmail", via: "google", status: "active", detail: OWNER.email },
    { provider: "gcal", via: "google", status: "active", detail: OWNER.email },
    { provider: "granola", via: "granola_api", status: "active", detail: "Checks for new notes every 5 minutes" },
    { provider: "whatsapp", via: "beeper_server", status: "active", detail: "+354 *** **34" },
    { provider: "linkedin", via: "beeper_server", status: "active", detail: "linkedin.com/in/erik-lund-example" },
    { provider: "attio", via: "attio_oauth", status: "active", detail: "Imprint workspace · 5 open deals" },
    { provider: "gdrive", status: "not_connected", detail: "For past proposals" },
  ];

  const david = people[5];
  const priya = people[6];
  store.loops.push(
    {
      id: id("loop"),
      personId: david.id,
      state: "waiting_on",
      triggerType: "inbound_push",
      summary: "Intro to Seedcamp's portfolio GTM lead",
      waitingNudgeAt: t + 3 * D - 2 * H,
      waitingLabel: "Will draft a nudge in 3 days if David stays silent",
      nudge: { kind: "reply_email", payload: { to: "david@seedcamp.com", subject: "Re: Intro to your portfolio GTM lead", body: "Hi David, bringing this back up in case it got buried. Still keen on the intro to your GTM lead if it's easy.\n\nBest,\nErik" } },
      priorityScore: 0.4,
      createdAt: t - 2 * D,
      updatedAt: t - 2 * D,
    },
    {
      id: id("loop"),
      personId: priya.id,
      state: "waiting_on",
      triggerType: "inbound_push",
      summary: "Partnership terms sent, waiting for signature",
      waitingNudgeAt: t + 1 * D,
      waitingLabel: "Will draft a nudge tomorrow if Priya stays silent",
      nudge: { kind: "reply_email", payload: { to: "priya@stripe.com", subject: "Re: Partnership terms", body: "Hi Priya, checking whether legal had a chance to look at the terms. Happy to jump on a call if anything needs changing.\n\nBest,\nErik" } },
      priorityScore: 0.4,
      createdAt: t - 4 * D,
      updatedAt: t - 4 * D,
    },
  );
  store.signals.push(
    { id: id("sig"), personId: david.id, loopId: store.loops[0].id, channel: "gmail", direction: "outbound", externalId: "gm-david-1", occurredAt: t - 2 * D, rawText: "Hi David, would you intro me to your portfolio GTM lead? Two-line blurb below.", subject: "Intro to your portfolio GTM lead" },
    { id: id("sig"), personId: priya.id, loopId: store.loops[1].id, channel: "gmail", direction: "outbound", externalId: "gm-priya-1", occurredAt: t - 4 * D, rawText: "Hi Priya, attached are the partnership terms we discussed. Let me know if legal has questions.", subject: "Partnership terms" },
  );
  const tom = people[3];
  const hanna = people[7];
  store.signals.push(
    { id: id("sig"), personId: tom.id, channel: "gmail", direction: "inbound", externalId: "gm-tom-0", occurredAt: t - 30 * D, subject: "Renewal", rawText: "Hi Erik, our renewal is in January. Let's talk early December, the team is happy." },
    { id: id("sig"), personId: tom.id, channel: "gmail", direction: "outbound", externalId: "gm-tom-00", occurredAt: t - 29 * D, subject: "Re: Renewal", rawText: "Great to hear, Tom. I'll put a call in for the first week of December.\n\nBest,\nErik" },
    { id: id("sig"), personId: hanna.id, channel: "whatsapp", direction: "inbound", externalId: "wa-hanna-0", occurredAt: t - 3 * D, rawText: "So good seeing you on Saturday!" },
    { id: id("sig"), personId: hanna.id, channel: "whatsapp", direction: "outbound", externalId: "wa-hanna-00", occurredAt: t - 3 * D + 20 * MIN, rawText: "Same! The kids were a riot." },
  );
  const pitchPerson = person({ displayName: "LeadFlow Agency", company: "LeadFlow", scope: "work", identifiers: { emails: ["hello@leadflow.agency"], phones: [], linkedin: [], names: [] } }, 0);
  store.people.push(pitchPerson);
  const pitchLoop = { id: id("loop"), personId: pitchPerson.id, state: "handled_silent" as const, triggerType: "inbound_push" as const, summary: "Cold pitch from LeadFlow", priorityScore: 0.05, createdAt: t - 20 * H, updatedAt: t - 20 * H };
  store.loops.push(pitchLoop);
  const pitchArt = { id: id("art"), loopId: pitchLoop.id, kind: "archive_cold_pitch" as const, primaryActionLabel: "Archive", draftPayload: { subject: "10x your outbound in 30 days" }, payload: { subject: "10x your outbound in 30 days" }, requiresGate2: false, idempotencyKey: id("idem"), executedAt: t - 20 * H, shadowPatternKey: "archive_cold_pitch" };
  store.artifacts.push(pitchArt);
  store.receipts.push({ id: id("rcpt"), loopId: pitchLoop.id, personId: pitchPerson.id, artifactId: pitchArt.id, patternKey: "archive_cold_pitch", text: "Archived cold pitch from LeadFlow", at: t - 20 * H, undone: false });
  log(store, "graduation", "archive_cold_pitch: graduated by backtest (7 of 7 past pitches archived unread)");
}

export function backtestSignals(t: number): RawSignal[] {
  const maya = { name: "Maya Chen", email: "maya@northwind.io", company: "Northwind" };
  const jonasLi = { name: "Jonas Weber", linkedin: "https://www.linkedin.com/in/jonasweber" };
  const jonasWa = { name: "Jonas Weber", phone: "+49 176 12345678" };
  const sofia = { name: "Sofia Ramos", email: "sofia@arcadia.vc", company: "Arcadia Capital" };
  const history: RawSignal[] = [
    { channel: "gmail", direction: "outbound", externalId: "gm-maya-0", occurredAt: t - 8 * D, subject: "Imprint x Northwind", text: "Hi Maya, good to meet you at SaaStr Europa. Short version: Imprint drafts the follow-ups your AEs owe after every call and keeps Attio current. Would Thursday at 16:00 work for 30 minutes?", from: maya },
    { channel: "gmail", direction: "inbound", externalId: "gm-maya-00", occurredAt: t - 7 * D, subject: "Re: Imprint x Northwind", text: "Thursday at 16:00 works. I'll bring two of our AE leads.", from: maya },
    { channel: "linkedin", direction: "inbound", externalId: "li-jonas-0", occurredAt: t - 9 * D, text: "Hi Erik, saw your post about follow-ups dying in CRMs. Very much our problem at Helix.", from: jonasLi },
    { channel: "linkedin", direction: "outbound", externalId: "li-jonas-00", occurredAt: t - 8 * D, text: "Thanks Jonas. I'm at Slush next week, happy to grab a coffee there.", from: jonasLi },
    { channel: "gmail", direction: "outbound", externalId: "gm-sofia-0", occurredAt: t - 19 * D, subject: "Thanks for today", text: "Hi Sofia, thanks for the time today. Deck attached. I'll send week-4 retention by cohort with the December numbers.\n\nBest,\nErik", from: sofia },
    { channel: "gmail", direction: "inbound", externalId: "gm-sofia-00", occurredAt: t - 19 * D + 3 * H, subject: "Re: Thanks for today", text: "Thanks Erik. A data room link would help the partners too.", from: sofia },
    { channel: "gmail", direction: "outbound", externalId: "gm-sofia-000", occurredAt: t - 16 * D, subject: "Re: Thanks for today", text: "Here's the data room: lund.example/dr/arcadia. Everything up to November is in there.\n\nBest,\nErik", from: sofia },
  ];
  return [
    ...history,
    {
      channel: "gmail",
      direction: "inbound",
      externalId: "gm-maya-1",
      occurredAt: t - 3 * D,
      subject: "Agenda for Thursday",
      text: "Hi Erik, for Thursday: I'd like to cover how the pilot would work for our 12 AEs and what it costs. Our CFO signs off anything over €10k. Maya",
      from: { name: "Maya Chen", email: "maya@northwind.io", company: "Northwind" },
    },
    {
      channel: "granola",
      direction: "meeting",
      externalId: "gr-northwind-1",
      occurredAt: t - 20 * H,
      subject: "Northwind x Imprint pilot scoping",
      text: "Maya: We'd want Gmail and Attio covered for the 12 AEs, and the follow-ups from calls are where we lose deals. Can you send something we can take to our CFO by Wednesday? Erik: Yes, I'll send the proposal tomorrow with pilot pricing.",
      from: { name: "Maya Chen", email: "maya@northwind.io", company: "Northwind" },
      prep: {
        trigger: "granola_promise",
        summary: "Proposal follow-up ready after Maya's call",
        decayLabel: "Promised for today",
        decayInMin: 9 * 60,
        priority: 0.9,
        offerContext: { client: "Northwind", scope: ["Gmail and Attio for 12 AEs", "Call follow-ups drafted from Granola", "Weekly review with Maya's team"], hours: 60, hourlyRate: 180, deadline: "the end of January" },
        drafts: [
          {
            kind: "reply_email",
            payload: {
              to: "maya@northwind.io",
              subject: "Northwind pilot proposal",
              body: "Hi Maya,\n\nThanks for the time yesterday. As promised, here is the pilot for your 12 AEs: Gmail and Attio connected, call follow-ups drafted from Granola, and a weekly review with your team.\n\nPricing is €180/hour (approx. 60 hours). We can do a 10% discount if you sign before the 20th.\n\nWould Tuesday or Wednesday work for a 20-minute walkthrough with your CFO?\n\nCheers,\nErik",
            },
          },
          {
            kind: "crm_update",
            shadowPatternKey: "crm_log_after_granola",
            payload: crmDiff("att_northwind", "Northwind pilot", [
              { field: "Stage", from: "Discovery", to: "Proposal sent" },
              { field: "Next step", from: "Scoping call", to: "CFO review by Wed" },
              { field: "Amount", from: "-", to: "€10,800" },
            ], "Scoping call: 12 AEs, Gmail + Attio, CFO signs off over €10k."),
          },
        ],
      },
    },
    {
      channel: "linkedin",
      direction: "inbound",
      externalId: "li-jonas-1",
      occurredAt: t - 6 * D,
      text: "Great meeting you at Slush, Erik. Let's continue on WhatsApp, easier for me.",
      from: jonasLi,
    },
    { channel: "whatsapp", direction: "outbound", externalId: "wa-jonas-0", occurredAt: t - 6 * D + 2 * H, text: "Hey Jonas, Erik here. Good meeting you today!", from: jonasWa },
    { channel: "whatsapp", direction: "inbound", externalId: "wa-jonas-00", occurredAt: t - 6 * D + 3 * H, text: "Likewise. I'll talk to the team and come back to you.", from: jonasWa },
    {
      channel: "whatsapp",
      direction: "inbound",
      externalId: "wa-jonas-1",
      occurredAt: t - 2 * D,
      text: "Hey Erik, Jonas from Helix here. What would 25 seats look like? Board meets Thursday and I want to bring a number.",
      from: { name: "Jonas Weber", phone: "+49 176 12345678" },
      prep: {
        trigger: "inbound_push",
        summary: "Jonas asked for 25-seat pricing two days ago",
        decayLabel: "Board meets Thu",
        decayInMin: 2 * 24 * 60,
        priority: 0.8,
        drafts: [
          {
            kind: "reply_whatsapp",
            payload: {
              to: "Jonas Weber",
              body: "Hi Jonas, good to hear from you. 25 seats is €39 per seat per month, so €975/month. We can do 10% off if you go annual. Want me to put it on one page for the board?",
            },
          },
          {
            kind: "crm_update",
            shadowPatternKey: "crm_log_deal_email",
            payload: crmDiff("att_helix", "Helix Labs", [
              { field: "Stage", from: "Qualified", to: "Pricing shared" },
              { field: "Seats", from: "-", to: "25" },
            ], "Asked for 25-seat pricing for board on Thursday."),
          },
        ],
      },
    },
    {
      channel: "gcal",
      direction: "meeting",
      externalId: "cal-arcadia-1",
      occurredAt: t,
      subject: "Imprint x Arcadia, follow-up",
      text: "Calendar: Imprint x Arcadia follow-up with Sofia Ramos.",
      from: { name: "Sofia Ramos", email: "sofia@arcadia.vc", company: "Arcadia Capital" },
      prep: {
        trigger: "manual_pull",
        summary: "Brief ready for your call with Sofia",
        decayLabel: "Meeting in 25m",
        decayInMin: 25,
        priority: 0.85,
        drafts: [
          {
            kind: "meeting_brief",
            payload: {
              meetingAt: t + 25 * MIN,
              title: "Imprint x Arcadia, follow-up",
              bullets: [
                "Last call (18 Nov): she asked for week-4 retention by cohort. You promised December numbers.",
                "She has not opened the data room link from 21 Nov.",
                "Arcadia led Helix Labs' seed. Jonas is asking for pricing right now.",
                "Open question from her: how you avoid becoming a feature of Gmail.",
              ],
            },
          },
          {
            kind: "reply_email",
            payload: {
              to: "sofia@arcadia.vc",
              subject: "Agenda for today",
              body: "Hi Sofia,\n\nLooking forward to it. Proposed agenda: December retention by cohort, what we learned from the first 40 founders, and the round timeline.\n\nBest,\nErik",
            },
          },
        ],
      },
    },
  ];
}

export interface Simulation {
  key: string;
  label: string;
  detail: string;
  signals?: (t: number) => RawSignal[];
}

export const SIMULATIONS: Simulation[] = [
  {
    key: "maya_followup",
    label: "Maya emails again",
    detail: "Same person, new signal: appends to her card and refreshes the draft instead of a second card.",
    signals: (t) => [
      {
        channel: "gmail",
        direction: "inbound",
        externalId: "gm-maya-2",
        occurredAt: t,
        subject: "Re: Agenda for Thursday",
        text: "One more thing: can the proposal include onboarding support for the team?",
        from: { name: "Maya Chen", email: "maya@northwind.io" },
        prep: {
          trigger: "inbound_push",
          summary: "Proposal ready, now with onboarding support",
          decayLabel: "Promised for today",
          decayInMin: 8 * 60,
          priority: 0.92,
          drafts: [
            {
              kind: "reply_email",
              payload: {
                to: "maya@northwind.io",
                subject: "Northwind pilot proposal",
                body: "Hi Maya,\n\nThanks for the time yesterday. As promised, here is the pilot for your 12 AEs: Gmail and Attio connected, call follow-ups drafted from Granola, a weekly review with your team, and two onboarding sessions for the AEs.\n\nPricing is €180/hour (approx. 60 hours). We can do a 10% discount if you sign before the 20th.\n\nWould Tuesday or Wednesday work for a 20-minute walkthrough with your CFO?\n\nCheers,\nErik",
              },
            },
          ],
        },
      },
    ],
  },
  {
    key: "tom_call",
    label: "Granola: Lumen renewal call",
    detail: "Tom asks for 24 months at 15% off. The pricing rule isn't known yet, so the card asks one question first.",
    signals: (t) => [
      {
        channel: "granola",
        direction: "meeting",
        externalId: "gr-lumen-1",
        occurredAt: t,
        subject: "Lumen renewal",
        text: "Tom: We're happy, and we'd sign for 24 months if you can do 15% off. Erik: Let me get back to you on that today.",
        from: { name: "Tom Becker", email: "tom@lumen.de", company: "Lumen" },
        prep: {
          trigger: "granola_promise",
          summary: "Tom wants 24 months at 15% off",
          decayLabel: "Promised today",
          decayInMin: 6 * 60,
          priority: 0.75,
          drafts: [],
          clarify: {
            question: "Tom asked for 15% off a 24-month renewal. What's your line?",
            pills: ["Yes, 15% for 24 months", "Counter at 10%", "Annual only, no discount"],
            resolutions: {
              "Yes, 15% for 24 months": tomHint("Done, 15% off for a 24-month term works for us. I'll send the updated order form today.", "24 months", "15% off", { title: "24 months earns 15%", instruction: "A 24-month commitment can get up to 15% off." }),
              "Counter at 10%": tomHint("For 24 months I can do 10% off, which is the most we offer on multi-year terms. Shall I send the order form on that basis?", "24 months", "10% off", { title: "Multi-year cap: 10%", instruction: "Multi-year deals get at most 10% off. Counter higher asks at 10%." }),
              "Annual only, no discount": tomHint("We keep renewals annual and at list price, so I'd rather not lock in 24 months at a discount. Happy to renew for 12 months as is.", "12 months", "List price", { title: "Renewals annual, list price", instruction: "Renewals stay annual at list price. No multi-year discounts." }),
            },
          },
        },
      },
    ],
  },
  {
    key: "hanna",
    label: "WhatsApp from Hanna (personal)",
    detail: "A personal contact. The card is Personal · Private, has no CRM step, and edits only teach personal lenses.",
    signals: (t) => [
      {
        channel: "whatsapp",
        direction: "inbound",
        externalId: "wa-hanna-1",
        occurredAt: t,
        text: "Dinner Sunday at 7? Bringing the kids, can you do dessert?",
        from: { name: "Hanna", phone: "+354 856 1234" },
        prep: {
          trigger: "inbound_push",
          summary: "Hanna asked about Sunday dinner",
          priority: 0.55,
          drafts: [{ kind: "reply_whatsapp", payload: { to: "Hanna", body: "Yes, Sunday at 7 works. I'll bring dessert.\n\nBest,\nErik" } }],
        },
      },
    ],
  },
  {
    key: "lea_call",
    label: "Granola: Oakline discovery call",
    detail: "A call whose only follow-up is a CRM log. Before graduation it's a card; after graduation it's handled silently with Undo.",
    signals: (t) => [
      {
        channel: "granola",
        direction: "meeting",
        externalId: `gr-oakline-${t}`,
        occurredAt: t,
        subject: "Oakline discovery",
        text: "Lea: We have 8 AEs on HubSpot today, moving to Attio in Q1. Send us a pilot outline after the holidays.",
        from: { name: "Lea Fischer", email: "lea@oakline.com", company: "Oakline" },
        prep: {
          trigger: "granola_promise",
          summary: "Log Oakline discovery call to Attio",
          priority: 0.4,
          drafts: [
            {
              kind: "crm_update",
              shadowPatternKey: "crm_log_after_granola",
              payload: crmDiff("att_oakline", "Oakline", [
                { field: "Stage", from: "Discovery", to: "Qualified" },
                { field: "Next step", from: "-", to: "Pilot outline in January" },
              ], "8 AEs, moving HubSpot to Attio in Q1."),
            },
          ],
        },
      },
    ],
  },
  {
    key: "cold_pitch",
    label: "Cold agency pitch",
    detail: "Already graduated from the backtest: archived without a card, with a receipt and Undo.",
    signals: (t) => [
      {
        channel: "gmail",
        direction: "inbound",
        externalId: `gm-pitch-${t}`,
        occurredAt: t,
        subject: "Quick question about Imprint's pipeline",
        text: "Hi Erik, we help B2B founders 10x your outbound with done-for-you lead gen. Worth a quick call?",
        from: { name: "Growthwave", email: "sam@growthwave.io", company: "Growthwave" },
      },
    ],
  },
  {
    key: "noise",
    label: "Newsletter + recruiter",
    detail: "Two signals that must produce zero cards: a newsletter (triage) and a LinkedIn recruiter (Never rule).",
    signals: (t) => [
      { channel: "gmail", direction: "inbound", externalId: `gm-news-${t}`, occurredAt: t, subject: "This week in SaaS", text: "Top 10 posts this week. View in browser. Unsubscribe.", from: { name: "SaaS Weekly", email: "news@saasweekly.com" } },
      { channel: "linkedin", direction: "inbound", externalId: `li-rec-${t}`, occurredAt: t, text: "Hi Erik, I'm hiring for a stealth AI startup, open role as Head of Product?", from: { name: "Kim Recruiter", linkedin: "kimrecruits" } },
    ],
  },
  { key: "lea_self_log", label: "You log Oakline in Attio yourself", detail: "Shadow Mode compares your own Attio update with its hidden prediction." },
  { key: "advance_3d", label: "Skip ahead 3 days", detail: "Runs silence timers: anyone who stayed quiet gets a nudge card." },
];

function tomHint(sentence: string, length: string, discount: string, learn: { title: string; instruction: string }) {
  return {
    trigger: "granola_promise" as const,
    summary: "Renewal reply ready for Tom",
    decayLabel: "Promised today",
    decayInMin: 6 * 60,
    priority: 0.75,
    learn,
    drafts: [
      { kind: "reply_email" as const, payload: { to: "tom@lumen.de", subject: "Lumen renewal", body: `Hi Tom,\n\nThanks for the call. ${sentence}\n\nBest,\nErik` } },
      {
        kind: "crm_update" as const,
        shadowPatternKey: "crm_log_after_granola",
        payload: crmDiff("att_lumen", "Lumen renewal", [
          { field: "Stage", from: "Renewal", to: "Terms proposed" },
          { field: "Contract length", from: "12 months", to: length },
          { field: "Discount", from: "-", to: discount },
        ], `Renewal call: Tom asked 24 months at 15%. Answered: ${discount}.`),
      },
    ],
  };
}
