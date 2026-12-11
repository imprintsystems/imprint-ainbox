// What a conversation's last messages ask, read with plain patterns (no outside service).
// English, German/Swiss German, French, Spanish, Italian. Used alone in "Just my inbox", as the fallback
// when TypeSafe has no answer, and instead of TypeSafe when the patterns are confident (confidentRead).
//
// JavaScript's \b only knows ASCII letters, so patterns start and end on ASCII letters or use (?:^|\W).

export interface AskHit {
  key: "ask" | "low_signal" | "nothing_asked";
  weight: number;
  label: string;
}

const W = { ask: 2, low_signal: -2, nothing_asked: 0 };

export const ASK = new RegExp(
  [
    "\\?",
    // English
    "\\b(can you|could you|would you|let me know|please)\\b",
    // German / Swiss German
    "\\b(kannst du|könntest du|chasch|chönntsch|bitte|lass mich wissen|gib mir bescheid|säg mer|meld di|meld dich)\\b",
    // French
    "\\b(est-ce que|peux-tu|tu peux|pourrais-tu|pouvez-vous|vous pouvez|pourriez-vous|dis-moi|dites-moi|tiens-moi au courant|merci de|stp|svp|s'il te pla[iî]t|s'il vous pla[iî]t|envoie-moi|envoyez-moi)",
    // Spanish
    "\\b(puedes|podrías|podrias|me dices|por favor|avísame|avisame)",
    // Italian
    "\\b(puoi|potresti|fammi sapere|per favore)\\b",
  ].join("|"),
  "i",
);

export const ASKS: [RegExp, number, string][] = [
  [
    /\b(decide|decision|should we|okay for you|what do you think|yes or no|sollen wir|sölle mer|söll i|einverstanden|ok für dich|passt (das|dir|es)|was meinsch|was denksch|was meinst du|ja oder nein|on fait|tu en penses quoi|qu'en penses-tu|qu'en pensez-vous|[cç]a te va|ok pour toi|oui ou non|on valide|tu valides|vous validez|qué opinas|que opinas|te parece|che ne pensi|ti va bene)\b/i,
    3,
    "asks for a decision",
  ],
  [/(CHF|EUR|USD|€|\$|\b(price|pricing|budget|invoice|offer|pay|cost|preis|rechnung|angebot|zahlen|kosten|prix|tarifs?|devis|facture|paiement|payer|co[uû]t|precio|factura|presupuesto|prezzo|fattura|preventivo)\b)/i, 3, "asks about money"],
  [
    /\b(when|today|tomorrow|monday|tuesday|wednesday|thursday|friday|weekend|meeting|call|time|wann|heute|morgen|montag|dienstag|mittwoch|donnerstag|freitag|wochenende|termin|ziit|zeit|quand|aujourd'hui|demain|lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche|semaine|rdv|rendez-vous|r[ée]union|dispo|disponible|cr[ée]neau|heure|cu[aá]ndo|mañana|manana|hoy|reuni[oó]n|quando|domani|oggi|riunione|\d{1,2}[.:h]\d{2}|\d{1,2}\.\d{1,2}\.)\b/i,
    2,
    "asks about a date",
  ],
  [/\b(pdf|doc|docs|deck|slides|contract|version|file|report|link|send|share|vertrag|datei|schick|schicke|envoie|envoyer|envoyez|fichier|document|pr[ée]sentation|contrat|lien|partage|env[ií]a|enviar|archivo|documento|contrato|enlace|invia|manda|contratto)\b/i, 2, "asks for a document"],
];

const EMOJI_ONLY = /^[\p{Extended_Pictographic}\p{Emoji_Component}\s!?.]+$/u;
const LINK_ONLY = /^\s*https?:\/\/\S+\s*$/i;
const LAUGH = /^(ha){2,}|^(he){2,}|^(ah){2,}|^lol\b|^lmao\b|^xd\b|^mdr\b|^ptdr\b|^(ja){2,}|^😂/i;

function plainOf(texts: string[]) {
  return texts.map((t) => t.trim()).filter(Boolean);
}

/** The best reading of their messages since our last one. */
export function readAsk(texts: string[]): AskHit | null {
  const asking = texts.filter((t) => ASK.test(t));
  if (asking.length) {
    for (const [re, weight, label] of ASKS) if (asking.some((t) => re.test(t))) return { key: "ask", weight, label };
    return { key: "ask", weight: W.ask, label: "asks a question" };
  }
  const plain = plainOf(texts);
  if (!plain.length) return null;
  if (plain.every((t) => EMOJI_ONLY.test(t))) return { key: "low_signal", weight: W.low_signal, label: "just a reaction" };
  if (plain.every((t) => LINK_ONLY.test(t))) return { key: "low_signal", weight: W.low_signal, label: "only a link" };
  if (plain.every((t) => LAUGH.test(t) || t.split(/\s+/).length <= 3)) return { key: "low_signal", weight: W.low_signal, label: "small talk" };
  return { key: "nothing_asked", weight: W.nothing_asked, label: "nothing asked" };
}

/**
 * Cases the patterns get right on their own, so no conversation text needs to leave for TypeSafe:
 * only reactions, emoji, laughs or links; or a real question ("?") about money, a date, a document or a
 * decision. Everything else (indirect asks, work or personal, kind of conversation) goes to TypeSafe.
 */
export function confidentRead(texts: string[]): AskHit | null {
  const plain = plainOf(texts);
  if (!plain.length) return null;
  if (plain.every((t) => EMOJI_ONLY.test(t) || LINK_ONLY.test(t) || LAUGH.test(t))) return readAsk(plain);
  const questions = plain.filter((t) => t.includes("?"));
  for (const [re, weight, label] of ASKS) if (questions.some((t) => re.test(t))) return { key: "ask", weight, label };
  return null;
}
